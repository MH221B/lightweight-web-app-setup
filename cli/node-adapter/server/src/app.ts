import "reflect-metadata";
import {
  Catch,
  Global,
  HttpException,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
  type Type,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  NodeAdapter,
  type NestNodeApplication,
  type NodeRequest,
  type NodeResponse,
} from "@nestjs/platform-node";
import { ORPCModule } from "@orpc/nest";
import compression from "compression";
import { createNotFoundHandler, type HostingOptions } from "@server/hosting";
import { NotesModule } from "@server/notes/notes.module";

// Nest wraps its own errors in HttpException; body parser errors arrive as
// plain errors carrying a statusCode.
const statusOf = (error: unknown) => {
  const status =
    error instanceof HttpException
      ? error.getStatus()
      : ((error as { statusCode?: unknown; status?: unknown } | null)?.statusCode ??
        (error as { status?: unknown } | null)?.status);
  return typeof status === "number" && status >= 400 && status <= 599 ? status : 500;
};

const hasJsonType = (request: NodeRequest) => {
  const contentType = request.headers["content-type"];
  return (
    typeof contentType === "string" && contentType.toLowerCase().startsWith("application/json")
  );
};

const emptyJsonError = () =>
  Object.assign(new Error("Empty JSON body"), { status: 400, statusCode: 400 });

const rejectedTarget = Symbol("rejectedTarget");

export async function createApp(
  db: object,
  options: HostingOptions & { notesModule?: Type<unknown> } = {},
) {
  const notFound = createNotFoundHandler(options);
  @Global()
  @Module({ providers: [{ provide: "DATABASE", useValue: db }], exports: ["DATABASE"] })
  class DatabaseModule {}

  @Module({
    imports: [ORPCModule.forRoot({}), DatabaseModule, options.notesModule ?? NotesModule],
  })
  class AppModule {}

  @Catch()
  class ErrorFilter implements ExceptionFilter {
    async catch(error: unknown, host: ArgumentsHost) {
      const request = host.switchToHttp().getRequest<NodeRequest>();
      const reply = host.switchToHttp().getResponse<NodeResponse>();
      const status = statusOf(error);
      const cause = (error as { cause?: unknown } | null)?.cause;
      if (
        status === 400 &&
        (error instanceof SyntaxError ||
          cause instanceof SyntaxError ||
          (error as { type?: unknown } | null)?.type === "entity.parse.failed")
      )
        return reply.status(400).send({ error: "Invalid JSON body" });
      if (status === 400 && cause instanceof URIError) return notFound(request, reply);
      if ((request as unknown as Record<symbol, unknown>)[rejectedTarget])
        return notFound(request, reply);
      if (status === 404) return notFound(request, reply);
      if (status >= 400 && status < 500) {
        const message = status === 413 ? "Payload too large" : `Request failed (${status})`;
        return reply.status(status).send({ error: message });
      }
      console.error(error);
      return reply.status(500).send({ error: "Internal server error" });
    }
  }

  const app = await NestFactory.create<NestNodeApplication>(AppModule, new NodeAdapter(), {
    logger: false,
  });
  const adapter = app.getHttpAdapter();
  const router = adapter.getInstance();
  router.onRejectedTarget = (request) => {
    // The router answers a malformed target with a 400 before its error
    // middleware; mark it so the exception filter can answer with the
    // hosting 404 instead.
    (request as unknown as Record<symbol, unknown>)[rejectedTarget] = true;
  };
  app.use((request: NodeRequest, _response: NodeResponse, next: (error?: Error) => void) => {
    const contentLength = request.headers["content-length"];
    const hasBody =
      contentLength !== undefined || request.headers["transfer-encoding"] !== undefined;
    if (request.method === "POST" && hasJsonType(request) && (!hasBody || contentLength === "0"))
      return next(emptyJsonError());
    next();
  });
  // A chunked request can carry no bytes, which body-parser otherwise turns
  // into `{}`. The verify hook sees the raw buffer after any framing is
  // decoded, so it catches empty chunked bodies as well as empty streams with
  // a misleading or absent Content-Length. The public type omits `verify`, but
  // the Node adapter's body parser supports it and honors the error status.
  app.useBodyParser("json", {
    limit: "1mb",
    verify: (_request: unknown, _response: unknown, buffer: Buffer) => {
      if (buffer.length === 0) throw emptyJsonError();
    },
  } as Parameters<typeof app.useBodyParser<"json">>[1]);
  app.use(compression({ threshold: 1024 }));
  app.useGlobalFilters(new ErrorFilter());
  await app.init();
  return app;
}
