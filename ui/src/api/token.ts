const KEY = 'factory-token';
export function readToken(): string | undefined {
  const fromUrl = new URLSearchParams(window.location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem(KEY, fromUrl);
    const u = new URL(window.location.href); u.searchParams.delete('token');
    window.history.replaceState({}, '', u.toString());
  }
  return sessionStorage.getItem(KEY) ?? undefined;
}
