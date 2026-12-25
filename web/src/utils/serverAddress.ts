export function normalizeServerAddress(raw: string, slot: 'lan' | 'home_wan' | 'cloud'): string {
  const address = raw.trim().split('#')[0].replace(/\/+$/, '');
  if (!address) return '';
  const explicitScheme = /^https?:\/\//i.test(address);
  try {
    const url = new URL(explicitScheme ? address : `${slot === 'cloud' ? 'https' : 'http'}://${address}`);
    if (url.username || url.password || !url.hostname) return '';
    if (!explicitScheme && slot !== 'cloud' && !/:[0-9]+$/.test(address.split('/')[0])) url.port = '3001';
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function localHostCredential(status: Pick<LocalServerStatus, 'localUrl' | 'hostPassword' | 'external' | 'running'>) {
  const url = normalizeServerAddress(status.localUrl, 'lan');
  return { url, value: url && status.running && !status.external ? status.hostPassword : '' };
}

export function passwordForServer(credential: {url: string; value: string}, normalizedUrl: string) {
  return normalizedUrl && credential.url === normalizedUrl ? credential.value : '';
}
