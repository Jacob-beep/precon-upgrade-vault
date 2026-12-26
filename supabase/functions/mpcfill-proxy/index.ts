// Supabase Edge Function: mpcfill-proxy
// Queries MPCFill's editorSearch endpoint server-side (avoiding browser CORS)
// and returns the highest-DPI community scan Google Drive image URLs per card name.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  try {
    const body = await req.json();
    const cardNames: string[] = Array.isArray(body?.cards)
      ? body.cards.map((n: unknown) => String(n || '').trim()).filter(Boolean)
      : [];

    if (cardNames.length === 0) {
      return new Response(JSON.stringify({ results: {} }), {
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const queries = cardNames.slice(0, 120).map((name) => ({
      query: name.split(' // ')[0].trim(),
      cardType: 'CARD',
    }));

    const searchRes = await fetch('https://api.mpcfill.com/2/editorSearch/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'PreconVaultProxyStudio/1.0',
      },
      body: JSON.stringify({
        searchSettings: {
          searchTypeSettings: { fuzzySearch: false, filterCardbacks: false },
          sourceSettings: { sources: [] },
          filterSettings: {
            minimumDPI: 600,
            maximumDPI: 1500,
            maximumSize: 30,
            languages: ['EN'],
            includesTags: [],
            excludesTags: ['NSFW'],
          },
        },
        queries,
      }),
    });

    if (!searchRes.ok) {
      return new Response(
        JSON.stringify({ results: {}, error: `MPCFill HTTP ${searchRes.status}` }),
        { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const searchJson = await searchRes.json();
    const results: Record<string, { url: string; dpi?: number }> = {};

    const cardMap = searchJson?.results || {};
    for (const rawName of cardNames) {
      const cleanKey = rawName.split(' // ')[0].trim().toLowerCase();
      const entry = cardMap[cleanKey]?.CARD || cardMap[rawName.toLowerCase()]?.CARD;
      if (Array.isArray(entry) && entry.length > 0) {
        const bestId = entry[0];
        if (typeof bestId === 'string' && bestId.length > 5) {
          results[rawName.toLowerCase()] = {
            url: `https://lh3.googleusercontent.com/d/${bestId}=w1600`,
          };
        }
      }
    }

    return new Response(JSON.stringify({ results }), {
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ results: {}, error: String(err) }),
      { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
