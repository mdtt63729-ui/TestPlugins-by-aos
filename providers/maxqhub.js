/**
 * MaxQHub Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension MaxQHub (adult hub).
 *
 * Aggregates 6 NSFW sources: Eporner, xHamster, MissAV, MxPorn, BestJavPorn, JavGuru.
 * Search fans out across all sources; each source resolves its best title match
 * into direct MP4 / HLS links. Source logic is ported from the original Kotlin.
 */

/* =========================================================================
   CONFIG BLOCK: If a source changes domain, update ONLY these base URLs.
   ========================================================================= */
var SOURCES = {
    eporner: 'https://www.eporner.com',
    xhamster: 'https://xhamster46.desi',
    missav: 'https://missav.live',
    mxporn: 'https://mxporn.gg',
    bestjavporn: 'https://www.bestjavporn.com',
    javguru: 'https://jav.guru'
};
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 2500;
    var timer;
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function getText(url, referer, timeoutMs) {
    try {
        var headers = { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };
        if (referer) headers['Referer'] = referer;
        var res = await safeFetch(url, { headers: headers }, timeoutMs || 3000);
        if (!res || !res.ok) return '';
        return await res.text();
    } catch (_) { return ''; }
}

async function getJson(url, timeoutMs) {
    try {
        var res = await safeFetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } }, timeoutMs || 2000);
        if (!res || !res.ok) return null;
        return await res.json();
    } catch (_) { return null; }
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/\((19|20)\d{2}\)/g, '').replace(/\[[^\]]*\]/g, '').replace(/\([^)]*\)/g, '').trim(); }
function decodeEntities(s) { return String(s || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' '); }
function stripTags(s) { return decodeEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function absoluteUrl(href, base) {
    href = decodeEntities(String(href || '').trim());
    if (/^https?:\/\//i.test(href)) return href;
    if (href.indexOf('//') === 0) return 'https:' + href;
    var b = String(base || '').replace(/\/+$/, '');
    if (href.charAt(0) === '/') return b + href;
    return b + '/' + href;
}
function qualityFromUrl(url) {
    var u = String(url || '');
    var m = u.match(/(\d{3,4})x(\d{3,4})/);
    if (m && Number(m[2]) >= 144 && Number(m[2]) <= 4320) return qualityLabel(Number(m[2]));
    m = u.match(/(?:^|[^\d])(\d{3,4})p/);
    if (m && Number(m[1]) >= 144 && Number(m[1]) <= 4320) return qualityLabel(Number(m[1]));
    return '';
}
function qualityLabel(h) {
    h = Number(h) || 0;
    if (h >= 2000) return '4K 2160p';
    if (h >= 1300) return '1440p';
    if (h >= 1000) return '1080p';
    if (h >= 700) return '720p';
    if (h >= 460) return '480p';
    if (h > 0) return h + 'p';
    return 'Auto';
}
function qualityFromLabel(label, url) {
    var t = String(label || '') + ' ' + String(url || '');
    if (/2160|4k|uhd/i.test(t)) return '4K 2160p';
    if (/1440|2k/i.test(t)) return '1440p';
    if (/1080|fhd/i.test(t)) return '1080p';
    if (/720|\bhd\b/i.test(t)) return '720p';
    if (/480|sd/i.test(t)) return '480p';
    return qualityFromUrl(url) || 'Auto';
}

function unpackPacker(html) {
    var out = '';
    var re = /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/g, m;
    while ((m = re.exec(html)) !== null) {
        var payload = m[1], dict = m[4].split('|');
        out += payload.replace(/\b\w+\b/g, function(word) {
            var idx = parseInt(word, 36);
            if (!isNaN(idx) && idx >= 0 && idx < dict.length && dict[idx]) return dict[idx];
            return word;
        }) + '\n';
    }
    return out;
}

function jsonArrayAfter(text, marker) {
    var markerIndex = text.indexOf(marker);
    if (markerIndex < 0) return null;
    var start = text.indexOf('[', markerIndex);
    if (start < 0) return null;
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < text.length; i++) {
        var ch = text[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
        } else {
            if (ch === '"') inStr = true;
            else if (ch === '[') depth++;
            else if (ch === ']') { depth--; if (depth === 0) return text.slice(start, i + 1); }
        }
    }
    return null;
}

function extractExtensionUrls(text, ext) {
    var re = new RegExp('https?://[^"\'\\s<>\\\\]+\\.' + ext + '[^"\'\\s<>\\\\]*', 'gi');
    var out = [], seen = {}, m;
    while ((m = re.exec(text)) !== null) {
        var u = decodeEntities(m[0]).replace(/\\+$/, '');
        if (!seen[u]) { seen[u] = true; out.push(u); }
    }
    return out;
}

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || '';
    var origTitle = extraArgs.originalTitle || '';
    if (!title && tmdbId) {
        var type = mediaType === 'movie' ? 'movie' : 'tv';
        var data = await getJson(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', 3000);
        if (data) {
            title = data.title || data.name || '';
            origTitle = data.original_title || data.original_name || '';
            year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
        }
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '' };
}

function scoreItem(item, meta) {
    var it = normalize(item.title);
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (it && tt && it === tt) score += 100;
    else if (it && tt && (it.indexOf(tt) >= 0 || tt.indexOf(it) >= 0)) score += 55;
    if (ot && it && it.indexOf(ot) >= 0) score += 35;
    var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
    if (tw.length) {
        var hits = 0;
        tw.forEach(function(w) { if (it.indexOf(w) >= 0) hits++; });
        score += Math.round(40 * hits / tw.length);
    }
    return score;
}

function makeStream(src, meta, isMovie, sNum, eNum, url, quality, type, referer, serverName) {
    var q = quality || 'Auto';
    var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
    var display = 'MaxQHub | ' + serverName + ' • [ENG] (' + q + ')';
    var title = isMovie
        ? meta.title + ' (' + (meta.year || '2024') + ') [ENG] - MaxQHub ' + serverName + ' [' + q + ']'
        : meta.title + ' ' + epTag + ' [ENG] - MaxQHub ' + serverName + ' [' + q + ']';
    return {
        name: display,
        title: title,
        url: url,
        quality: q,
        type: type || (/\.m3u8(\?|$)/i.test(url) ? 'm3u8' : 'mp4'),
        provider: 'maxqhub',
        language: 'eng',
        headers: { 'User-Agent': UA, 'Referer': referer || '/' }
    };
}

/* ------------------------------- Eporner ------------------------------- */

async function epornerSearch(query) {
    var slug = encodeURIComponent(query.trim()).replace(/%20/g, '-');
    var html = await getText(SOURCES.eporner + '/search/' + slug + '/', SOURCES.eporner + '/', 3000);
    if (!html) return [];
    var out = [], seen = {}, re = /<a\b[^>]*href=["']([^"']*\/video-[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, m;
    var idx = html.indexOf('id="vidresults"');
    var scope = idx >= 0 ? html.slice(idx) : html;
    while ((m = re.exec(scope)) !== null) {
        var href = absoluteUrl(m[1], SOURCES.eporner);
        var text = stripTags(m[2]);
        if (!text || text.length < 2) {
            var am = m[0].match(/title=["']([^"']+)["']/i);
            text = am ? decodeEntities(am[1]) : '';
        }
        if (!text || seen[href]) continue;
        if (/\/search\//i.test(href)) continue;
        seen[href] = true;
        out.push({ title: text, url: href });
        if (out.length >= 20) break;
    }
    return out;
}

async function epornerResolve(item, meta, isMovie, sNum, eNum) {
    var videoUrl = item.url;
    var idm = videoUrl.match(/(?:(?:embed|video)-|hd-porn\/)([A-Za-z0-9]+)/);
    if (!idm) return [];
    var videoId = idm[1];
    var embedUrl = SOURCES.eporner + '/embed/' + videoId + '/';
    var embedHtml = await getText(embedUrl, videoUrl, 3000);
    if (!embedHtml) return [];
    var hashRaw = (embedHtml.match(/EP\.video\.player\.hash\s*=\s*['"]([^'"]+)['"]/) || embedHtml.match(/hash\s*[:=]\s*["']([\da-fA-F]{32})["']/) || [])[1];
    if (!hashRaw) return [];
    var hash = (hashRaw.match(/.{1,8}/g) || []).map(function(chunk) {
        try { return parseInt(chunk, 16).toString(36); } catch (_) { return chunk; }
    }).join('');
    var xhrUrl = SOURCES.eporner + '/xhr/video/' + videoId + '?hash=' + encodeURIComponent(hash) +
        '&domain=www.eporner.com&pixelRatio=1&playerWidth=0&playerHeight=0&fallback=false&embed=true' +
        '&supportedFormats=hls,dash,h265,vp9,av1,mp4&_=' + Date.now();
    var body = await getText(xhrUrl, embedUrl, 3000);
    if (!body) return [];
    var root;
    try { root = JSON.parse(body); } catch (_) { return []; }
    var sources = root && root.sources;
    if (!sources || typeof sources !== 'object') return [];
    var out = [], seen = {};
    Object.keys(sources).forEach(function(kind) {
        var group = sources[kind];
        if (!group || typeof group !== 'object') return;
        Object.keys(group).forEach(function(key) {
            var node = group[key];
            if (!node || typeof node !== 'object') return;
            var url = String(node.src || node.srcFallback || '').trim();
            if (!/^https?:\/\//i.test(url) || url.indexOf('/dload/') >= 0) return;
            if (seen[url]) return;
            seen[url] = true;
            var label = String(node.labelShort || node.label || key || '');
            var quality = qualityFromLabel(label, url);
            var type = (kind.toLowerCase() === 'hls' || /\.m3u8/i.test(url)) ? 'm3u8' : 'mp4';
            out.push(makeStream('eporner', meta, isMovie, sNum, eNum, url, quality, type, SOURCES.eporner + '/', 'Eporner'));
        });
    });
    return out;
}

/* ------------------------------- xHamster ------------------------------- */

async function xhamsterSearch(query) {
    var html = await getText(SOURCES.xhamster + '/search/' + encodeURIComponent(query.trim()), SOURCES.xhamster + '/', 3000);
    if (!html) return [];
    var marker = '"videoThumbProps":';
    var cursor = 0, arrText = null;
    while (true) {
        var idx = html.indexOf(marker, cursor);
        if (idx < 0) break;
        arrText = jsonArrayAfter(html.slice(idx), marker);
        if (arrText) break;
        cursor = idx + marker.length;
    }
    if (!arrText) return [];
    var arr;
    try { arr = JSON.parse(arrText); } catch (_) { return []; }
    if (!Array.isArray(arr)) return [];
    var out = [], seen = {};
    arr.forEach(function(o) {
        if (!o || !o.pageURL || !o.title) return;
        var u = absoluteUrl(o.pageURL, SOURCES.xhamster);
        if (seen[u]) return;
        seen[u] = true;
        out.push({ title: String(o.title).trim(), url: u });
    });
    return out.slice(0, 20);
}

async function xhamsterResolve(item, meta, isMovie, sNum, eNum) {
    var html = await getText(item.url, SOURCES.xhamster + '/', 3000);
    if (!html) return [];
    var normalized = html.replace(/\\\//g, '/');
    var masters = extractExtensionUrls(html, 'm3u8');
    extractExtensionUrls(normalized, 'm3u8').forEach(function(u) { if (masters.indexOf(u) < 0) masters.push(u); });
    var out = [], seen = {};
    masters.forEach(function(u) {
        if (seen[u]) return;
        seen[u] = true;
        out.push(makeStream('xhamster', meta, isMovie, sNum, eNum, u, qualityFromUrl(u) || 'Auto', 'm3u8', item.url, 'xHamster'));
    });
    if (!out.length) {
        extractExtensionUrls(normalized, 'mp4').forEach(function(u) {
            if (seen[u]) return;
            seen[u] = true;
            out.push(makeStream('xhamster', meta, isMovie, sNum, eNum, u, qualityFromUrl(u) || 'Auto', 'mp4', item.url, 'xHamster'));
        });
    }
    return out;
}

/* -------------------------------- MissAV -------------------------------- */

async function missavSearch(query) {
    var html = await getText(SOURCES.missav + '/en/search/' + encodeURIComponent(query.trim()), SOURCES.missav + '/', 3000);
    if (!html || html.indexOf('Just a moment') >= 0) return [];
    var chunks = html.split(/<div[^>]*class=["'][^"']*thumbnail\s+group[^"']*["'][^>]*>/i).slice(1);
    var out = [], seen = {};
    chunks.forEach(function(c) {
        var hrefM = c.match(/<a\b[^>]*href=["']([^"']+)["']/i);
        if (!hrefM) return;
        var href = hrefM[1];
        if (href.indexOf('/en/') < 0) return;
        var u = absoluteUrl(href, SOURCES.missav);
        if (seen[u]) return;
        var title = '';
        var imgM = c.match(/<img\b[^>]*>/i);
        if (imgM) {
            var altM = imgM[0].match(/alt=["']([^"']+)["']/i);
            if (altM) title = decodeEntities(altM[1]).trim();
        }
        if (!title) {
            var altA = hrefM[0].match(/alt=["']([^"']+)["']/i);
            if (altA) title = decodeEntities(altA[1]).trim();
        }
        if (!title || title.length < 2) return;
        seen[u] = true;
        out.push({ title: title, url: u });
    });
    return out.slice(0, 20);
}

async function missavResolve(item, meta, isMovie, sNum, eNum) {
    var html = await getText(item.url, SOURCES.missav + '/', 3000);
    if (!html) return [];
    var unpacked = unpackPacker(html);
    var links = [], seen = {};
    var reDirect = /source\d*\s*=\s*\\?['"]([^'"]+\.m3u8[^'"]*)['"]/gi, m;
    while ((m = reDirect.exec(unpacked)) !== null) {
        var u = m[1].replace(/\\+$/, '').trim();
        if (!seen[u]) { seen[u] = true; links.push(u); }
    }
    extractExtensionUrls(unpacked, 'm3u8').concat(extractExtensionUrls(html, 'm3u8')).forEach(function(u) {
        if (!seen[u]) { seen[u] = true; links.push(u); }
    });
    links.sort(function(a, b) { return qualityRank(qualityFromUrl(b)) - qualityRank(qualityFromUrl(a)); });
    return links.map(function(u) {
        return makeStream('missav', meta, isMovie, sNum, eNum, u, qualityFromUrl(u) || 'Auto', 'm3u8', item.url, 'MissAV');
    });
}

function qualityRank(q) {
    if (/2160|4k/i.test(q)) return 2160;
    if (/1440/i.test(q)) return 1440;
    if (/1080/i.test(q)) return 1080;
    if (/720/i.test(q)) return 720;
    if (/480/i.test(q)) return 480;
    return 0;
}

/* -------------------------------- MxPorn -------------------------------- */

async function mxpornSearch(query) {
    var html = await getText(SOURCES.mxporn + '/search/' + encodeURIComponent(query.trim()) + '/', SOURCES.mxporn + '/', 3000);
    if (!html) html = await getText(SOURCES.mxporn + '/search/' + encodeURIComponent(query.trim()), SOURCES.mxporn + '/', 3000);
    if (!html) return [];
    var out = [], seen = {}, re = /<a\b([^>]*class=["'][^"']*\bvideo\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(html)) !== null) {
        var attrs = m[1], inner = m[2];
        var hrefM = attrs.match(/href=["']([^"']+)["']/i);
        if (!hrefM) continue;
        var href = decodeEntities(hrefM[1]);
        if (!href || href === '#' || /\/category\//i.test(href)) continue;
        var title = (attrs.match(/title=["']([^"']+)["']/i) || [])[1] || '';
        if (!title) {
            var h2 = inner.match(/<h2[^>]*class=["'][^"']*vtitle[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i);
            if (h2) title = stripTags(h2[1]);
        }
        title = decodeEntities(title).trim();
        if (!title) continue;
        var u = absoluteUrl(href, SOURCES.mxporn);
        if (seen[u]) continue;
        seen[u] = true;
        out.push({ title: title, url: u });
        if (out.length >= 20) break;
    }
    return out;
}

async function mxpornResolve(item, meta, isMovie, sNum, eNum) {
    var html = await getText(item.url, SOURCES.mxporn + '/', 3000);
    if (!html) return [];
    var links = [], seen = {};
    var re = /<(?:video|source)\b[^>]*\bsrc=["']([^"']+)["']/gi, m;
    while ((m = re.exec(html)) !== null) {
        var u = decodeEntities(m[1]).trim();
        if (/^https?:\/\//i.test(u) && !seen[u]) { seen[u] = true; links.push(u); }
    }
    extractExtensionUrls(html, 'mp4').forEach(function(u) {
        if (!seen[u]) { seen[u] = true; links.push(u); }
    });
    return links.map(function(u) {
        return makeStream('mxporn', meta, isMovie, sNum, eNum, u, qualityFromUrl(u) || 'Auto', 'mp4', item.url, 'MxPorn');
    });
}

/* ------------------------------ BestJavPorn ------------------------------ */

function parseBestJavCards(html) {
    var chunks = html.split(/<article[^>]*class=["'][^"']*loop-video[^"']*["'][^>]*>/i).slice(1);
    var out = [], seen = {};
    chunks.forEach(function(c) {
        var aM = c.match(/<a\b([^>]*)>/i);
        if (!aM) return;
        var hrefM = aM[1].match(/href=["']([^"']+)["']/i);
        if (!hrefM) return;
        var href = decodeEntities(hrefM[1]);
        if (href.indexOf('/video/') < 0 && !/^https?:\/\//i.test(href)) return;
        var u = absoluteUrl(href, SOURCES.bestjavporn);
        if (seen[u]) return;
        var title = (aM[1].match(/title=["']([^"']+)["']/i) || [])[1] || '';
        if (!title) {
            var hM = c.match(/<header[^>]*class=["'][^"']*entry-header[^"']*["'][^>]*>([\s\S]*?)<\/header>/i);
            if (hM) title = stripTags(hM[1]);
        }
        title = decodeEntities(title).trim();
        if (!title) return;
        var mb = (c.match(/data-mediabook=["']([^"']+)["']/i) || [])[1] || '';
        seen[u] = true;
        out.push({ title: title, url: u, mediabook: mb ? decodeEntities(mb) : '' });
    });
    return out;
}

async function bestjavSearch(query) {
    var html = await getText(SOURCES.bestjavporn + '/en/search/' + encodeURIComponent(query.trim()) + '/', SOURCES.bestjavporn + '/', 3000);
    if (!html || html.indexOf('Just a moment') >= 0) return [];
    return parseBestJavCards(html).slice(0, 20);
}

async function bestjavResolve(item, meta, isMovie, sNum, eNum) {
    var html = await getText(item.url, SOURCES.bestjavporn + '/', 3000);
    if (!html) return [];
    var streams = [], seen = {};
    function addMp4(u, ref) {
        u = decodeEntities(String(u || '')).trim();
        if (!/^https?:\/\//i.test(u) || u.indexOf('.mp4') < 0 || seen[u]) return;
        seen[u] = true;
        streams.push(makeStream('bestjavporn', meta, isMovie, sNum, eNum, u, qualityFromUrl(u) || 'Auto', 'mp4', ref || item.url, 'BestJavPorn'));
    }
    if (item.mediabook) addMp4(item.mediabook, item.url);
    var title = (html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i) || html.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '';
    title = decodeEntities(stripTags(title));
    var code = (title.match(/[A-Za-z0-9]{2,12}-\d{2,8}/) || item.url.match(/[A-Za-z0-9]{2,12}-\d{2,8}/) || [])[0];
    if (code && !streams.length) {
        var html2 = await getText(SOURCES.bestjavporn + '/en/search/' + encodeURIComponent(code) + '/', item.url, 3000);
        if (html2) {
            var cards = parseBestJavCards(html2);
            cards.forEach(function(card) {
                var hay = (card.title + ' ' + card.url).toLowerCase();
                if (hay.indexOf(code.toLowerCase()) >= 0 && card.mediabook) addMp4(card.mediabook, item.url);
            });
        }
    }
    // Fallback: direct mp4 in detail page markup
    if (!streams.length) {
        extractExtensionUrls(html, 'mp4').forEach(function(u) { addMp4(u, item.url); });
    }
    return streams;
}

/* -------------------------------- JavGuru -------------------------------- */

async function javguruSearch(query) {
    var html = await getText(SOURCES.javguru + '/?s=' + encodeURIComponent(query.trim()), SOURCES.javguru + '/', 3000);
    if (!html) return [];
    var chunks = html.split(/<div[^>]*class=["'][^"']*inside-article[^"']*["'][^>]*>/i).slice(1);
    var out = [], seen = {};
    chunks.forEach(function(c) {
        var h2 = c.match(/<h2[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i);
        var attrs = h2 ? h2[1] : '';
        var inner = h2 ? h2[2] : '';
        var hrefM = attrs.match(/href=["']([^"']+)["']/i);
        if (!hrefM) return;
        var href = decodeEntities(hrefM[1]);
        if (href.indexOf('jav.guru') < 0 && href.indexOf('/') !== 0) return;
        var u = absoluteUrl(href, SOURCES.javguru);
        if (seen[u]) return;
        var title = (attrs.match(/title=["']([^"']+)["']/i) || [])[1] || stripTags(inner);
        title = decodeEntities(title).trim();
        if (!title) return;
        seen[u] = true;
        out.push({ title: title, url: u });
    });
    return out.slice(0, 20);
}

async function javguruResolve(item, meta, isMovie, sNum, eNum) {
    var html = await getText(item.url, SOURCES.javguru + '/', 3000);
    if (!html) return [];
    var gateways = [], seenG = {};
    var reG = /"iframe_url"\s*:\s*"([A-Za-z0-9+/=]+)"/g, m;
    while ((m = reG.exec(html)) !== null) {
        var decoded = '';
        try { decoded = atob(m[1]); } catch (_) {}
        if (/^https?:\/\//i.test(decoded) && !seenG[decoded]) { seenG[decoded] = true; gateways.push(decoded); }
    }
    var streams = [], seen = {};
    for (var gi = 0; gi < gateways.length; gi++) {
        var gateway = gateways[gi];
        var first = await getText(gateway, item.url, 3000);
        if (!first) continue;
        var base = (first.match(/base:\s*['"]([^'"]+)['"]/) || [])[1];
        var rtype = (first.match(/rtype:\s*['"]([^'"]+)['"]/) || [])[1];
        var box = (first.match(/<div[^>]*class=["'][^"']*stream-box[^"']*["'][^>]*>/i) || [])[0];
        if (!base || !rtype || !box) continue;
        var token = '';
        var reT = /data-[a-z0-9]+="([0-9a-fA-F]+)"/g, tm;
        while ((tm = reT.exec(box)) !== null) token += tm[1];
        if (!token) continue;
        var realUrl = base + '?' + rtype + 'r=' + token.split('').reverse().join('');
        var real = await getText(realUrl, gateway, 3000);
        if (!real) continue;
        var unpacked = unpackPacker(real);
        var config = unpacked || real;
        var stream = '';
        var hm = config.match(/\\?"hls2\\?"\s*:\s*\\?"([^"\\]+)/) || config.match(/"hls2"\s*:\s*"([^"]+)"/);
        if (hm) stream = hm[1];
        if (!stream) {
            hm = config.match(/\\?"hls3\\?"\s*:\s*\\?"([^"\\]+)/) || config.match(/"hls3"\s*:\s*"([^"]+)"/);
            if (hm) stream = hm[1].replace(/master\.txt/g, 'master.m3u8');
        }
        if (!stream) {
            var extracted = extractExtensionUrls(config, 'm3u8');
            if (extracted.length) stream = extracted[0];
        }
        if (stream && !seen[stream]) {
            seen[stream] = true;
            streams.push(makeStream('javguru', meta, isMovie, sNum, eNum, stream, qualityFromUrl(stream) || 'Auto', 'm3u8', item.url, 'JavGuru'));
        }
        if (streams.length) break;
    }
    return streams;
}

/* --------------------------- Source orchestration --------------------------- */

var SRC_FNS = {
    eporner: { label: 'Eporner', search: epornerSearch, resolve: epornerResolve },
    xhamster: { label: 'xHamster', search: xhamsterSearch, resolve: xhamsterResolve },
    missav: { label: 'MissAV', search: missavSearch, resolve: missavResolve },
    mxporn: { label: 'MxPorn', search: mxpornSearch, resolve: mxpornResolve },
    bestjavporn: { label: 'BestJavPorn', search: bestjavSearch, resolve: bestjavResolve },
    javguru: { label: 'JavGuru', search: javguruSearch, resolve: javguruResolve }
};

async function runSource(key, meta, isMovie, sNum, eNum) {
    var src = SRC_FNS[key];
    if (!src) return [];
    var queries = [meta.title, stripTitle(meta.title)];
    var items = [];
    for (var qi = 0; qi < queries.length && !items.length; qi++) {
        if (!queries[qi]) continue;
        try { items = await src.search(queries[qi].trim()); } catch (_) { items = []; }
    }
    if (!items || !items.length) return [];
    items.sort(function(a, b) { return scoreItem(b, meta) - scoreItem(a, meta); });
    var out = [], seen = {};
    var maxCandidates = Math.min(items.length, 2);
    for (var ci = 0; ci < maxCandidates; ci++) {
        // Skip very poor matches when we already have a closer candidate
        if (ci > 0 && scoreItem(items[ci], meta) < 25) break;
        var resolved = [];
        try { resolved = await src.resolve(items[ci], meta, isMovie, sNum, eNum); } catch (_) { resolved = []; }
        for (var ri = 0; ri < resolved.length; ri++) {
            var st = resolved[ri];
            if (!st || !st.url || !/^https?:\/\//i.test(st.url)) continue;
            var k = st.url + '|' + st.quality;
            if (seen[k]) continue;
            seen[k] = true;
            out.push(st);
        }
        if (out.length && ci === 0 && scoreItem(items[0], meta) >= 60) break;
    }
    return out;
}

async function _rawGetStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1;
        var eNum = Number(episode) || 1;
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        var keys = Object.keys(SRC_FNS);
        var settled = await Promise.all(keys.map(function(key) {
            return Promise.race([
                runSource(key, meta, isMovie, sNum, eNum).catch(function() { return []; }),
                new Promise(function(resolve) { setTimeout(function() { resolve([]); }, 6000); })
            ]);
        }));
        var streams = [], seen = {};
        for (var i = 0; i < settled.length; i++) {
            var arr = settled[i] || [];
            for (var j = 0; j < arr.length; j++) {
                var st = arr[j];
                var k = st.url + '|' + st.quality;
                if (seen[k]) continue;
                seen[k] = true;
                streams.push(st);
            }
        }
        streams.sort(function(a, b) { return qualityRank(b.quality) - qualityRank(a.quality); });
        return streams;
    } catch (_) {
        return [];
    }
}

/* ---------- shared entry helpers ---------- */

var DEADLINE_MS = 12000;

function normalizeCallArgs(a, b, c, d, e) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var info = {};
    if (a && typeof a === 'object') {
        Object.assign(info, callArgs, a);
    } else {
        Object.assign(info, callArgs);
        if (a !== undefined && a !== null && a !== '') info.tmdbId = a;
        if (b) info.mediaType = b;
        if (c !== undefined && c !== null && c !== '') info.season = c;
        if (d !== undefined && d !== null && d !== '') info.episode = d;
        if (e && typeof e === 'object') Object.assign(info, e);
    }
    return info;
}

function pickArg(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
        var v = obj[keys[i]];
        if (v !== undefined && v !== null && v !== '') return v;
    }
    return '';
}

async function getStreams(mediaInfo, mediaType, season, episode, extraArgs) {
    var info = normalizeCallArgs(mediaInfo, mediaType, season, episode, extraArgs);
    var tmdbId = String(pickArg(info, ['tmdbId', 'tmdb_id', 'tmdbID', 'id']) || '').trim();
    if (!tmdbId || /^tt\d+/i.test(tmdbId)) return [];
    var type = String(pickArg(info, ['mediaType', 'media_type', 'type']) || 'movie').toLowerCase();
    var sNum = Number(pickArg(info, ['season', 'seasonNumber', 'season_number'])) || 1;
    var eNum = Number(pickArg(info, ['episode', 'episodeNumber', 'episode_number'])) || 1;
    try {
        return await Promise.race([
            _rawGetStreams(tmdbId, type, sNum, eNum, info),
            new Promise(function(resolve) { setTimeout(function() { resolve([]); }, DEADLINE_MS); })
        ]);
    } catch (_) {
        return [];
    }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
