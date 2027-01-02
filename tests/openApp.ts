import { open as openNsh, type App, type OpenOptions } from "nsh/test";

export async function open(entry: string, options?: OpenOptions | null): Promise<App> {
  const app = await openNsh(entry, options);
  if (entry.endsWith("App.tsx")) {
    await app.waitUntil(() => app.shows("id:settings") || app.shows("id:retry-open"), { timeout: 10000 });
  }
  return app;
}
