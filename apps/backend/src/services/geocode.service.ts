/**
 * Canada-focused geocoding via OpenStreetMap Nominatim (free, no API key).
 * Prefer full address + postal code for best accuracy.
 */
export type GeocodeResult = {
  latitude: number;
  longitude: number;
  displayName: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
};

function buildQuery(parts: {
  address?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
}): string {
  return [parts.address, parts.city, parts.province, parts.postalCode, parts.country || 'Canada']
    .map((p) => (p || '').trim())
    .filter(Boolean)
    .join(', ');
}

export async function geocodeCanadaAddress(input: {
  address?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
  freeText?: string;
}): Promise<GeocodeResult | null> {
  const q = (input.freeText || buildQuery(input)).trim();
  if (!q) return null;

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'json');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '1');
  url.searchParams.set('countrycodes', 'ca');

  const res = await fetch(url.toString(), {
    headers: {
      'User-Agent': 'YoobicOne/1.0 (store-geocoding; contact=admin@yoobic.local)',
      Accept: 'application/json',
    },
  });
  if (!res.ok) return null;
  const data = (await res.json()) as any[];
  if (!Array.isArray(data) || data.length === 0) return null;
  const hit = data[0];
  const addr = hit.address || {};
  return {
    latitude: parseFloat(hit.lat),
    longitude: parseFloat(hit.lon),
    displayName: hit.display_name,
    city: addr.city || addr.town || addr.village || addr.municipality,
    province: addr.state || addr.province,
    postalCode: addr.postcode,
    country: addr.country || 'Canada',
  };
}
