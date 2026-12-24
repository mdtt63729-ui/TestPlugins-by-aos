/**
 * DooFlix Ultra (Main) - Nuvio Provider
 *
 * Reconstructed from DooFlix 11.1 Java scrapers:
 *   - watchkar_java  ("Ultra (Main)")
 *   - drivehub_deep_java ("ExtraDrive")
 *   - hdm2_download_java cache flow
 *
 * Flow:
 *   1. Try WatchKar cache: stream.watchkar.com -> cdn.watchkar.com (validated with Range probe)
 *   2. Read cached links from links.watchkar.com/links.php (populated by the DooFlix 4KHDHub plugin)
 *   3. Resolve HubCloud / HubDrive / PixelDrain / direct hosts to direct playable URLs
 *   4. Validate cloud CDN links (workers.dev / r2.dev / etc.) and return only working streams
 *
 * No ads, no donation popups, no telemetry.
 */

var UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
var WK_UA = 'DooFlix-Watchkar/1.0';
var WK_REFERER = 'https://hdm2.app/';
var LINKS_API = 'https://links.watchkar.com/links.php';
var STREAM_API = 'https://stream.watchkar.com/';
var CDN_API = 'https://cdn.watchkar.com/';

function safeFetch(url, options, timeoutMs) {
    var timer;
    options = options || {};
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) {
            timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs || 8000);
        })
    ]).then(function(r) {
        clearTimeout(timer);
        return r;
    }, function(e) {
        clearTimeout(timer);
        throw e;
    });
}

async function httpText(url, headers, timeoutMs) {
    try {
        var res = await safeFetch(url, { headers: headers || {}, redirect: 'follow' }, timeoutMs || 8000);
        if (!res) return null;
        var text = '';
        try { text = await res.text(); } catch (_) { text = ''; }
        return { status: res.status, url: res.url || url, text: text || '' };
    } catch (_) {
        return null;
    }
}

async function httpJson(url, headers, timeoutMs) {
    var r = await httpText(url, headers, timeoutMs);
    if (!r || !r.text) return null;
    try { return JSON.parse(r.text); } catch (_) { return null; }
}

function decodeEntities(s) {
    return String(s || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&#x2F;/gi, '/')
        .replace(/&#47;/g, '/')
        .replace(/\\\//g, '/');
}

function cleanUrl(u) {
    return String(u || '').trim()
        .replace(/\\\//g, '/')
        .replace(/ /g, '%20')
        .replace(/\[/g, '%5B')
        .replace(/\]/g, '%5D')
        .replace(/"/g, '%22')
        .replace(/</g, '%3C')
        .replace(/>/g, '%3E')
        .replace(/\{/g, '%7B')
        .replace(/\}/g, '%7D')
        .replace(/\|/g, '%7C')
        .replace(/\^/g, '%5E')
        .replace(/`/g, '%60');
}

function normalizeQuality(q) {
    var s = String(q || '').toLowerCase();
    if (/2160|4k|uhd/.test(s)) return '2160p';
    if (/1440/.test(s)) return '1440p';
    if (/1080|fhd/.test(s)) return '1080p';
    if (/720|hd/.test(s)) return '720p';
    if (/480|sd/.test(s)) return '480p';
    if (/360/.test(s)) return '360p';
    return '';
}

function detectQuality(text) {
    var m = String(text || '').match(/\b(2160p|4k|1440p|1080p|720p|480p|360p)\b/i);
    return m ? normalizeQuality(m[1]) : '';
}

function qualityRank(q) {
    var n = normalizeQuality(q);
    return { '2160p': 6, '1440p': 5, '1080p': 4, '720p': 3, '480p': 2, '360p': 1 }[n] || 0;
}

function detectType(url, fallback) {
    var s = String(url || '').toLowerCase();
    if (/\.m3u8(\?|$)/.test(s) || /m3u8/.test(s)) return 'm3u8';
    if (/\.mp4(\?|$)/.test(s)) return 'mp4';
    if (/\.mkv(\?|$)/.test(s)) return 'mkv';
    return fallback || 'mkv';
}

function b64Decode(s) {
    try {
        s = String(s || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
        while (s.length % 4) s += '=';
        return atob(s);
    } catch (_) { return ''; }
}

function parseAnchors(html) {
    var out = [];
    var re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    while ((m = re.exec(String(html || ''))) !== null) {
        out.push({
            href: decodeEntities(m[1]),
            text: decodeEntities(String(m[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
        });
    }
    return out;
}

/**
 * Probe a URL with a 1 KB range request. Only headers are read; the body is cancelled.
 * Returns { ok, url, ct, cl }.
 */
async function probeVideo(url, baseHeaders, timeoutMs) {
    var headers = Object.assign({ 'User-Agent': UA, 'Accept': '*/*', 'Range': 'bytes=0-1023' }, baseHeaders || {});
    try {
        var res = await safeFetch(url, { headers: headers, redirect: 'follow' }, timeoutMs || 8000);
        if (!res) return { ok: false };
        var st = res.status;
        var ct = (res.headers.get('content-type') || '').toLowerCase();
        var cd = (res.headers.get('content-disposition') || '').toLowerCase();
        var cl = res.headers.get('content-length') || '';
        var finalUrl = res.url || url;
        try {
            if (res.body && res.body.cancel) await res.body.cancel();
        } catch (_) {}
        var goodType = /^(video\/|audio\/|application\/vnd\.apple\.mpegurl|application\/x-mpegurl)/.test(ct) ||
            ct.indexOf('octet-stream') >= 0 ||
            ct.indexOf('matroska') >= 0 ||
            ct.indexOf('mp4') >= 0 ||
            ct.indexOf('mpegurl') >= 0 ||
            /filename=["']?[^"';]+\.(mkv|mp4|m3u8|webm|avi|mov)/i.test(cd);
        if ((st === 200 || st === 206) && goodType) {
            return { ok: true, url: finalUrl, ct: ct, cl: cl };
        }
        return { ok: false, status: st, ct: ct, finalUrl: finalUrl };
    } catch (_) {
        return { ok: false };
    }
}

function isMediaHint(url) {
    return /workers\.dev|r2\.dev|r2\.cloudflarestorage\.com|googleusercontent\.com|googleapis\.com|fastdl-one\.pages\.dev|instant\.busycdn\.xyz|\.(mkv|mp4|m3u8|webm|avi|mov)(\?|$)/i.test(String(url || ''));
}

function extractMediaFromHtml(html, baseUrl) {
    var out = [], seen = {};
    function add(u) {
        if (!u) return;
        try { u = new URL(decodeEntities(u), baseUrl).href; } catch (_) {}
        u = cleanUrl(u);
        if (!/^https?:\/\//i.test(u)) return;
        if (!isMediaHint(u) && !/\/api\/file\/|download/i.test(u)) return;
        if (seen[u]) return;
        seen[u] = true;
        out.push(u);
    }
    var anchors = parseAnchors(html);
    for (var i = 0; i < anchors.length; i++) {
        if (!/telegram|t\.me|hubcloudreport|how to|tutorial/i.test(anchors[i].text)) add(anchors[i].href);
    }
    var re = /https?:\/\/[^"'\s<>\\]+/gi, m;
    while ((m = re.exec(String(html || ''))) !== null) add(m[0]);
    return out;
}

/**
 * Resolve a single candidate URL found on a HubCloud/GamerXyt/HubDrive page.
 */
async function resolveCandidate(href, label, ctx, probeTimeout) {
    href = cleanUrl(decodeEntities(href));
    if (!/^https?:\/\//i.test(href)) return null;
    if (/t\.me\/|telegram\.me|hubcloud\.[a-z]+\/tg|hubcloud\.[a-z]+\/drive\/zd|tinyurl\.com|bit\.ly|winexch\.com|one\.one\.one\.one|google\.com\/search|bonuscaf\.com/i.test(href)) return null;

    var pd = href.match(/pixeldrain\.(?:com|dev)\/u\/([A-Za-z0-9]+)/i) ||
             href.match(/pixeldrain\.(?:com|dev)\/api\/file\/([A-Za-z0-9]+)/i);
    if (pd) {
        return {
            url: 'https://pixeldrain.com/api/file/' + pd[1] + '?download',
            label: 'PixelDrain',
            verified: false,
            quality: ctx.quality || '',
            size: ctx.size || '',
            headers: { 'User-Agent': UA, 'Referer': 'https://pixeldrain.com/' }
        };
    }

    if (/gofile\.io\/d\//i.test(href)) {
        var gid = (href.match(/gofile\.io\/d\/([A-Za-z0-9]+)/i) || [])[1];
        if (gid) {
            var gj = await httpJson('https://api.gofile.io/contents/' + gid + '?wt=4fd6sg89d7s6', { 'User-Agent': UA }, 8000);
            var children = gj && gj.data && gj.data.children ? gj.data.children : null;
            if (children) {
                var keys = Object.keys(children);
                for (var gi = 0; gi < keys.length; gi++) {
                    var node = children[keys[gi]];
                    if (node && node.link) {
                        var gpr = await probeVideo(cleanUrl(node.link), { 'User-Agent': UA }, probeTimeout);
                        if (gpr && gpr.ok) {
                            return { url: cleanUrl(gpr.url), label: 'GoFile', verified: true, quality: ctx.quality || '', size: ctx.size || '', headers: { 'User-Agent': UA } };
                        }
                    }
                }
            }
        }
        return null;
    }

    if (!isMediaHint(href) && !/hubcloud|hubdrive|drivehub|greenmotors|gamerxyt/i.test(href)) return null;

    var pr = await probeVideo(href, { 'Referer': 'https://hubcloud.mov/' }, probeTimeout);
    if (pr && pr.ok) {
        return {
            url: cleanUrl(pr.url),
            label: label || 'HubCloud',
            verified: true,
            quality: ctx.quality || detectQuality(decodeURIComponentSafe(pr.url)) || detectQuality(decodeURIComponentSafe(href)) || '',
            size: ctx.size || '',
            headers: { 'User-Agent': UA, 'Referer': 'https://hubcloud.mov/' }
        };
    }

    // Landing pages (fastdl / instant / pages.dev / etc.): open once and look for direct links.
    if (/fastdl-one\.pages\.dev|instant\.busycdn\.xyz|pages\.dev|blogspot|drive\.google\.com|gdflix|filepress|filebee/i.test(href)) {
        var landing = await httpText(href, { 'User-Agent': UA, 'Referer': 'https://hubcloud.mov/' }, 8000);
        if (landing && landing.text) {
            var links = extractMediaFromHtml(landing.text, landing.url || href);
            for (var i = 0; i < links.length && i < 4; i++) {
                var pr2 = await probeVideo(links[i], { 'Referer': 'https://hubcloud.mov/' }, probeTimeout);
                if (pr2 && pr2.ok) {
                    return {
                        url: cleanUrl(pr2.url),
                        label: label || 'HubCloud',
                        verified: true,
                        quality: ctx.quality || detectQuality(decodeURIComponentSafe(pr2.url)) || '',
                        size: ctx.size || '',
                        headers: { 'User-Agent': UA, 'Referer': 'https://hubcloud.mov/' }
                    };
                }
            }
        }
    }
    return null;
}

function decodeURIComponentSafe(s) {
    try { return decodeURIComponent(String(s || '')); } catch (_) { return String(s || ''); }
}

/**
 * Resolve HubDrive / HubCloud / GreenMotors pages into direct playable candidates.
 */
async function resolveProviderLink(url, referer, ctx, depth) {
    depth = depth || 0;
    if (depth > 2) return [];
    url = cleanUrl(decodeEntities(url));
    var out = [];
    var seen = {};

    function pushCand(c) {
        if (!c || !c.url || seen[c.url]) return;
        seen[c.url] = true;
        out.push(c);
    }

    // Direct file / Pixeldrain links do not need a page fetch.
    if (/pixeldrain\.|gofile\.io|workers\.dev|r2\.dev|r2\.cloudflarestorage\.com|\.(mkv|mp4|m3u8)(\?|$)/i.test(url) && !/hubcloud\.[a-z]+\/drive/i.test(url)) {
        pushCand(await resolveCandidate(url, '', ctx, 9000));
        return out;
    }

    var headers = { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,*/*', 'Referer': referer || 'https://hubcloud.cx/' };
    var page = await httpText(url, headers, 10000);
    if (!page || !page.text) return out;
    var body = page.text;

    // hbplay base64 player link
    var hb = (body.match(/hbplay\.pages\.dev\/\?u=([^"'\s<>]+)/i) || [])[1];
    if (hb) {
        var dec = b64Decode(decodeURIComponentSafe(hb));
        if (/^https?:\/\//i.test(dec)) pushCand(await resolveCandidate(dec, 'HubCloud', ctx, 9000));
    }

    // HubDrive-style page -> points at a HubCloud drive link
    var hc = body.match(/https?:\/\/hubcloud\.[a-z]+\/drive\/[A-Za-z0-9_-]+/i);
    if (hc && hc[0].replace(/\/+$/, '') !== url.replace(/\/+$/, '') && !/gamerxyt\.com/i.test(url)) {
        var nested = await resolveProviderLink(cleanUrl(hc[0]), 'https://hubdrive.tips/', ctx, depth + 1);
        nested.forEach(pushCand);
        if (out.length) return out;
    }

    // Collect GamerXyt resolver links
    var gx = [], m, re = /https?:\/\/gamerxyt\.com\/hubcloud\.php\?[^"'\s<>\\]+/gi;
    while ((m = re.exec(body)) !== null) {
        var gu = cleanUrl(decodeEntities(m[0]));
        if (gx.indexOf(gu) < 0) gx.push(gu);
    }
    if (!gx.length) {
        var inner = (body.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i) || [])[1];
        if (inner) {
            inner = cleanUrl(decodeEntities(inner));
            if (/gamerxyt\.com\/hubcloud\.php/i.test(inner)) gx.push(inner);
        }
    }

    var anchorSources = [body];
    for (var g = 0; g < gx.length && g < 2; g++) {
        var gpage = await httpText(gx[g], { 'User-Agent': UA, 'Referer': url, 'Accept': 'text/html,*/*' }, 10000);
        if (gpage && gpage.text) anchorSources.push(gpage.text);
    }

    var tasks = [];
    for (var s = 0; s < anchorSources.length; s++) {
        var anchors = parseAnchors(anchorSources[s]);
        for (var i = 0; i < anchors.length && i < 18; i++) {
            var href = anchors[i].href;
            var txt = anchors[i].text || '';
            if (!/^https?:\/\//i.test(href)) continue;
            if (/hubcloudreport|telegram|tutorial|how to|vpn|report/i.test(txt) && !/download/i.test(txt)) continue;
            if (/gamerxyt\.com\/hubcloud\.php|hubcloud\.[a-z]+\/drive\/zd|hubcloud\.[a-z]+\/tg|t\.me\//i.test(href)) continue;
            var lbl = 'HubCloud';
            if (/pixeldrain/i.test(href + ' ' + txt)) lbl = 'PixelDrain';
            else if (/10gbps|10 gbps/i.test(txt)) lbl = 'HubCloud 10Gbps';
            else if (/fast|instant/i.test(txt) || /fastdl|instant/i.test(href)) lbl = 'FastDL';
            else if (/fsl/i.test(txt)) lbl = 'FSL Server';
            else if (/direct/i.test(txt)) lbl = 'Direct';
            tasks.push(resolveCandidate(href, lbl, ctx, 9000).catch(function() { return null; }));
        }
    }

    // Also scan raw media URLs embedded in scripts / JSON
    for (var s2 = 0; s2 < anchorSources.length; s2++) {
        var raws = String(anchorSources[s2] || '').match(/https?:\/\/[^"'\s<>\\]+(?:workers\.dev|r2\.dev|\.mkv|\.mp4|\.m3u8)[^"'\s<>\\]*/gi) || [];
        for (var r = 0; r < raws.length && r < 4; r++) {
            tasks.push(resolveCandidate(raws[r], 'HubCloud', ctx, 9000).catch(function() { return null; }));
        }
    }

    var settled = await Promise.all(tasks);
    for (var k = 0; k < settled.length; k++) pushCand(settled[k]);
    return out;
}

async function resolveCacheItem(item) {
    if (!item || !item.url) return [];
    var url = cleanUrl(decodeEntities(item.url));
    var ctx = {
        quality: normalizeQuality(item.quality) || detectQuality(item.name) || detectQuality(url) || '',
        size: item.size || '',
        provider: item.provider || ''
    };
    try {
        if (/pixeldrain\.(com|dev)\/u\//i.test(url)) {
            var pid = (url.match(/\/u\/([A-Za-z0-9]+)/i) || [])[1];
            if (!pid) return [];
            return [{
                url: 'https://pixeldrain.com/api/file/' + pid + '?download',
                label: 'PixelDrain', verified: false, quality: ctx.quality, size: ctx.size,
                headers: { 'User-Agent': UA, 'Referer': 'https://pixeldrain.com/' }
            }];
        }
        if (/hubcloud\.|hubdrive\.|new\d*\.drivehub\.|drivehub\.|greenmotors\.|pixeldrain\.|gofile\.io/i.test(url)) {
            return await resolveProviderLink(url, 'https://hubcloud.cx/', ctx, 0);
        }
        if (isMediaHint(url)) {
            var pr = await probeVideo(url, { 'Referer': 'https://hubcloud.mov/' }, 9000);
            if (pr && pr.ok) {
                return [{
                    url: cleanUrl(pr.url), label: item.provider || 'Direct', verified: true,
                    quality: ctx.quality || detectQuality(url), size: ctx.size,
                    headers: { 'User-Agent': UA, 'Referer': 'https://hubcloud.mov/' }
                }];
            }
        }
        // Generic page: try resolving embedded media (new3.drivehub.dad etc.)
        if (/drivehub|drive\.dad|gdtot|filepress|gdflix/i.test(url)) {
            return await resolveProviderLink(url, 'https://hubcloud.cx/', ctx, 0);
        }
    } catch (_) {}
    return [];
}

async function checkWatchKarCache(tmdbId, type, season, episode) {
    try {
        var q = STREAM_API + '?id=' + encodeURIComponent(tmdbId);
        if (type === 'tv') q += '&type=tv&season=' + encodeURIComponent(season) + '&episode=' + encodeURIComponent(episode);
        var j = await httpJson(q, { 'User-Agent': WK_UA, 'Referer': WK_REFERER, 'Accept': 'application/json, */*' }, 8000);
        if (!j || !(Number(j.id) > 0)) return null;
        if (String(j.status || '').toLowerCase() !== 'completed') return null;
        var cdn = CDN_API + '?id=' + encodeURIComponent(String(j.id));
        var headers = { 'User-Agent': WK_UA, 'Referer': WK_REFERER, 'Accept': '*/*' };
        var pr = await probeVideo(cdn, headers, 9000);
        if (!pr || !pr.ok) return null;
        var title = String(j.title || '');
        var quality = detectQuality(title) || 'Auto';
        return {
            url: cdn,
            label: 'UltraStream',
            verified: true,
            quality: quality,
            size: '',
            headers: headers,
            title: title
        };
    } catch (_) {
        return null;
    }
}

async function fetchCachedLinks(tmdbId, type, season, episode) {
    try {
        var q = LINKS_API + '?id=' + encodeURIComponent(tmdbId) + '&type=' + type;
        if (type === 'tv') q += '&season=' + encodeURIComponent(season) + '&episode=' + encodeURIComponent(episode);
        var j = await httpJson(q, { 'User-Agent': WK_UA, 'Referer': WK_REFERER, 'Accept': 'application/json' }, 8000);
        return j && Array.isArray(j.data) ? j.data : [];
    } catch (_) {
        return [];
    }
}

function dedupeCacheItems(data) {
    // links.php usually returns a HubCloud + HubDrive pair with equal quality/size.
    // Keep one (prefer HubCloud) per quality/size/title group to avoid duplicate work.
    var groups = {}, order = [];
    for (var i = 0; i < data.length; i++) {
        var it = data[i];
        if (!it || !it.url) continue;
        var u = String(it.url);
        if (/t\.me|telegram/i.test(u)) continue;
        var key = String(it.quality || '') + '|' + String(it.size || '') + '|' + String(it.name || '') + '|' + String(it.episode || '');
        if (!groups[key]) {
            groups[key] = it;
            order.push(key);
        } else if (/hubcloud/i.test(u) && !/hubcloud/i.test(String(groups[key].url || ''))) {
            groups[key] = it;
        }
    }
    var items = order.map(function(k) { return groups[k]; });
    // Prefer items we can actually resolve: hubcloud/hubdrive/pixeldrain first.
    items.sort(function(a, b) {
        var ra = /hubcloud|hubdrive|pixeldrain|drivehub/i.test(a.url) ? 0 : 1;
        var rb = /hubcloud|hubdrive|pixeldrain|drivehub/i.test(b.url) ? 0 : 1;
        return ra - rb;
    });
    return items.slice(0, 8);
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        if (!tmdbId) return [];
        var type = String(mediaType || '').toLowerCase() === 'tv' ? 'tv' : 'movie';
        var sNum = parseInt(season, 10) || 1;
        var eNum = parseInt(episode, 10) || 1;

        var results = await Promise.all([
            checkWatchKarCache(tmdbId, type, sNum, eNum).catch(function() { return null; }),
            fetchCachedLinks(tmdbId, type, sNum, eNum).catch(function() { return []; })
        ]);
        var wk = results[0];
        var cache = dedupeCacheItems(results[1] || []);

        var resolved = await Promise.all(cache.map(function(it) {
            return resolveCacheItem(it).catch(function() { return []; });
        }));

        var raw = [];
        if (wk) raw.push(wk);
        for (var i = 0; i < resolved.length; i++) {
            for (var j = 0; j < resolved[i].length; j++) raw.push(resolved[i][j]);
        }

        var seen = {}, streams = [];
        for (var k = 0; k < raw.length; k++) {
            var s = raw[k];
            if (!s || !s.url) continue;
            var u = cleanUrl(s.url);
            if (seen[u]) continue;
            seen[u] = true;
            var q = normalizeQuality(s.quality) || detectQuality(s.title) || detectQuality(decodeURIComponentSafe(u)) || 'Auto';
            var label = s.label || 'HubCloud';
            var bits = ['DooFlix', label];
            if (s.quality) bits.push(s.quality);
            else if (q !== 'Auto') bits.push(q);
            if (s.size) bits.push(s.size);
            if (!s.verified) bits.push('unverified');
            streams.push({
                name: bits.join(' | '),
                title: (s.title ? s.title + ' - ' : '') + 'DooFlix [' + label + ']' + (s.quality ? ' (' + s.quality + ')' : '') + (s.size ? ' - ' + s.size : ''),
                url: u,
                quality: q,
                type: detectType(u, /pixeldrain/i.test(u) ? 'mkv' : 'mkv'),
                provider: 'dooflix_ultra',
                language: 'Multi',
                verified: !!s.verified,
                headers: s.headers || { 'User-Agent': UA }
            });
        }

        streams.sort(function(a, b) {
            var qa = qualityRank(a.quality), qb = qualityRank(b.quality);
            if (qa !== qb) return qb - qa;
            if (!!b.verified !== !!a.verified) return (b.verified ? 1 : 0) - (a.verified ? 1 : 0);
            return 0;
        });
        streams.forEach(function(s) { delete s.verified; });
        return streams;
    } catch (_) {
        return [];
    }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;

/* ===== Nuvio entry wrapper: dual contract + hard deadline (added) ===== */
var __DEADLINE_MS = 20000;
function __normalizeCallArgs(a, b, c, d, e) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var info = {};
    if (a && typeof a === 'object') { Object.assign(info, callArgs, a); }
    else {
        Object.assign(info, callArgs);
        if (a !== undefined && a !== null && a !== '') info.tmdbId = a;
        if (b) info.mediaType = b;
        if (c !== undefined && c !== null && c !== '') info.season = c;
        if (d !== undefined && d !== null && d !== '') info.episode = d;
        if (e && typeof e === 'object') Object.assign(info, e);
    }
    return info;
}
function __pickArg(obj, keys) {
    for (var i = 0; i < keys.length; i++) { var v = obj[keys[i]]; if (v !== undefined && v !== null && v !== '') return v; }
    return '';
}
function __withDeadline(promise, ms) {
    return new Promise(function(resolve) {
        var done = false;
        var timer = setTimeout(function() { if (!done) { done = true; resolve([]); } }, ms);
        Promise.resolve(promise).then(function(v) { if (!done) { done = true; clearTimeout(timer); resolve(v || []); } },
                                     function() { if (!done) { done = true; clearTimeout(timer); resolve([]); } });
    });
}
var __baseGetStreams = getStreams;
getStreams = async function(mediaInfo, mediaType, season, episode, extraArgs) {
    var info = __normalizeCallArgs(mediaInfo, mediaType, season, episode, extraArgs);
    var tmdbId = String(__pickArg(info, ['tmdbId', 'tmdb_id', 'tmdbID', 'id']) || '').trim();
    if (!tmdbId || /^tt\d+/i.test(tmdbId)) return [];
    var type = String(__pickArg(info, ['mediaType', 'media_type', 'type']) || 'movie').toLowerCase();
    var sNum = Number(__pickArg(info, ['season', 'seasonNumber', 'season_number'])) || 1;
    var eNum = Number(__pickArg(info, ['episode', 'episodeNumber', 'episode_number'])) || 1;
    try { return await __withDeadline(__baseGetStreams(tmdbId, type, sNum, eNum, info), __DEADLINE_MS); }
    catch (_) { return []; }
};
if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
