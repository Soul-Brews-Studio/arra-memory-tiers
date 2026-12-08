// What the Studio hands a page bundle (frontend/src/plugins/PluginBundle.tsx PageProps): only `host.api` is used here.
export interface PageProps {
  host: { api(path: string): string };
  options: Record<string, unknown>;
  params: Record<string, string>;
}
