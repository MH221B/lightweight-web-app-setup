import { Outlet, createRootRoute } from "@tanstack/react-router";

export const Route = createRootRoute({
  component: RootLayout,
});

function RootLayout() {
  return (
    <main className="page mx-auto flex min-h-screen max-w-[42rem] flex-col gap-1 px-3 py-4 min-[40rem]:px-4 min-[40rem]:pt-6 min-[40rem]:pb-12">
      <h1>Lightweight web app</h1>
      <Outlet />
    </main>
  );
}
