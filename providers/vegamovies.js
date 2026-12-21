/**
 * VegaMovies Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension VegaMovies (includes RogMovies DLE fallback).
 *
 * Flow: dynamic urls.json -> DLE search (search.php JSON / index.php POST / ?s=)
 *       -> detail page -> download buttons -> V-Cloud / HubCloud pages
 *       -> FSL/10Gbps/PixelDrain direct links.
 */

/* =========================================================================
   CONFIG BLOCK: If the site changes domain, update ONLY these URLs.
   ========================================================================= */
var BASE_URLS = ['https://vegamovies.mq', 'https://vegamovies31.co.in', 'https://www.vegamovies31.co.in'];
var ROG_URLS = ['https://rogmovies.boats', 'https://rogmovies.vip'];
var DYNAMIC_URLS_ENDPOINT = 'https://raw.githubusercontent.com/SaurabhKaperwan/Utils/refs/heads/main/urls.json';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var resolvedHosts = null;

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 2500;
    var timer;
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function getText(url, referer, timeoutMs, method, body) {
    try {
        var headers = { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };
        if (referer) headers['Referer'] = referer;
        var opts = { headers: headers };
        if (method) opts.method = method;
        if (body) {
            opts.body = body;
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
        var res = await safeFetch(url, opts, timeoutMs || 3000);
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
function stripTitle(t) { return String(t || '').replace(/^download\s+/i, '').replace(/\((19|20)\d{2}\)/g, '').replace(/\([^)]*\)/g, '').replace(/\b(?:480p|720p|1080p|2160p|4k|web-?dl|bluray|hindi|dual audio|esubs?)\b/gi, ' ').replace(/\s+/g, ' ').trim(); }
function decodeEntities(s) { return String(s || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'); }
function baseOf(url) { try { var u = new URL(url); return u.protocol + '//' + u.host; } catch (_) { return ''; } }

async function resolveHosts() {
    if (resolvedHosts) return resolvedHosts;
    var hosts = BASE_URLS.concat(ROG_URLS);
    try {
        var data = await getJson(DYNAMIC_URLS_ENDPOINT, 3500);
        if (data) {
            if (data.vegamovies) hosts.unshift(data.vegamovies);
            if (data.rogmovies) hosts.unshift(data.rogmovies);
        }
    } catch (_) {}
    var seen = {};
    resolvedHosts = hosts.filter(function(h) { if (!h || seen[h]) return false; seen[h] = true; return true; });
    return resolvedHosts;
}

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || '';
    var origTitle = extraArgs.originalTitle || '';
    if (!title && tmdbId) {
        var type = mediaType === 'movie' ? 'movie' : 'tv';
        var data = await getJson(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', 3200);
        if (data) {
            title = data.title || data.name || '';
            origTitle = data.original_title || data.original_name || '';
            year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
        }
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '' };
}

function scoreItem(item, meta, isMovie) {
    var it = normalize(item.title);
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (it && tt && it === tt) score += 100;
    else if (it && tt && (it.indexOf(tt) >= 0 || tt.indexOf(it) >= 0)) score += 55;
    if (ot && it && it.indexOf(ot) >= 0) score += 35;
    var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
    var hits = 0;
    tw.forEach(function(w) { if (it.indexOf(w) >= 0) hits++; });
    if (tw.length) score += Math.round(35 * hits / tw.length);
    var iy = (String(item.title || '').match(/\((19|20)\d{2}\)/) || [])[0];
    if (meta.year && iy) score += iy.slice(1, 5) === String(meta.year) ? 30 : (Math.abs(parseInt(iy.slice(1, 5), 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var isSeries = /series|season|s\d{1,2}/i.test(item.title) || /\/series|web-series/i.test(item.url || '');
    if (isMovie && !isSeries) score += 10;
    if (!isMovie && isSeries) score += 10;
    return score;
}

function qualityOf(text) {
    var t = String(text || '');
    if (/2160p|4k|uhd/i.test(t)) return '4K 2160p';
    if (/1440p|2k/i.test(t)) return '1440p';
    if (/1080p|fhd/i.test(t)) return '1080p';
    if (/720p/i.test(t)) return '720p';
    if (/480p/i.test(t)) return '480p';
    return 'Auto';
}

function parseLinks(html, base, filterFn) {
    var out = [], re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(html)) !== null) {
        var href = decodeEntities(m[1]).trim();
        var text = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
        if (!href || /^(#|javascript:|mailto:)/i.test(href)) continue;
        var abs = href;
        if (abs.indexOf('//') === 0) abs = 'https:' + abs;
        else if (abs.indexOf('/') === 0) abs = base + abs;
        else if (!/^https?:\/\//i.test(abs)) abs = base + '/' + abs;
        if (filterFn && !filterFn(abs, text)) continue;
        out.push({ url: abs, text: text, raw: m[0] });
    }
    return out;
}

async function searchHost(host, query, page) {
    var results = [];
    // 1) Legacy JSON search.php
    var jtxt = await getText(host + '/search.php?q=' + encodeURIComponent(query) + '&page=' + (page || 1), host + '/', 3200);
    if (jtxt && jtxt.trim().charAt(0) === '{') {
        try {
            var j = JSON.parse(jtxt);
            if (j && Array.isArray(j.hits)) {
                j.hits.forEach(function(h) {
                    var d = h && h.document;
                    if (d && d.permalink) results.push({ title: stripTitle(String(d.post_title || '').replace(/^Download\s+/i, '')), url: d.permalink });
                });
            }
        } catch (_) {}
    }
    if (results.length) return results;

    // 2) DLE POST search
    var html = await getText(host + '/index.php?do=search', host + '/', 3200, 'POST', 'do=search&subaction=search&story=' + encodeURIComponent(query));
    if (!html || html.indexOf('Just a moment') >= 0 || html.indexOf('cf-chl') >= 0) html = '';
    if (!html) html = await getText(host + '/index.php?do=search&subaction=search&story=' + encodeURIComponent(query), host + '/', 3200);
    if (!html) html = await getText(host + '/?s=' + encodeURIComponent(query), host + '/', 3200);
    if (!html) return [];

    var links = parseLinks(html, host, function(u, text) {
        if (u.indexOf(host) !== 0) return false;
        if (/\/category\/|\/tag\/|\/page\/|search|index\.php\?|wp-|feed|\/about|\/contact|\/dmca|\/privacy/i.test(u)) return false;
        if (!text || text.length < 3) return false;
        return /\/[^\/]+\/?$/.test(u) || /\/(movies|series|film|web-series)[^\/]*\//i.test(u);
    });
    // Prefer DLE sres-wrap or movie links, dedupe by url
    var seen = {};
    links.forEach(function(l) {
        if (seen[l.url]) return;
        seen[l.url] = true;
        results.push({ title: stripTitle(l.text), url: l.url });
    });
    return results.slice(0, 30);
}

function parseSearchJsonOrHtml() { return null; }

async function collectDetailLinks(detailHtml, detailUrl) {
    var base = baseOf(detailUrl);
    var candidatePages = [];
    // Movie buttons: <a href=...><button class="dwd-button">...</button></a>
    var reBtn = /<a\b[^>]*href=["']([^"']+)["'][^>]*>[\s\S]{0,300}?<button[^>]*class=["'][^"']*dwd-button[^"']*["']/gi, m;
    while ((m = reBtn.exec(detailHtml)) !== null) candidatePages.push(decodeEntities(m[1]));
    // Also direct links to known cloud hosts
    var directLinks = [];
    parseLinks(detailHtml, base, function(u, text) {
        return /vcloud|hubcloud|hubdrive|gdirect|gdflix|fastdlserver|filepress|drive\.google|pixeldrain|\.r2\.dev|\.m3u8|\.mp4/i.test(u) ||
               /v-?cloud|g-direct|hubcloud|download/i.test(text) && !/telegram|facebook|twitter|whatsapp/i.test(u);
    }).forEach(function(l) { directLinks.push(l); });

    // Fetch intermediate button pages, find V-Cloud / hubcloud anchors
    var cloudLinks = [];
    for (var i = 0; i < candidatePages.length && i < 6; i++) {
        var abs = candidatePages[i];
        if (abs.indexOf('//') === 0) abs = 'https:' + abs;
        else if (abs.indexOf('/') === 0) abs = base + abs;
        else if (!/^https?:\/\//i.test(abs)) abs = base + '/' + abs;
        if (/vcloud|hubcloud|pixeldrain|\.m3u8|\.mp4/i.test(abs)) { cloudLinks.push(abs); continue; }
        var page = await getText(abs, detailUrl);
        if (!page) continue;
        parseLinks(page, baseOf(abs), function(u, text) {
            return /vcloud|hubcloud|pixeldrain|\.m3u8|\.mp4|\.mkv|r2\.dev/i.test(u) || /v-?cloud/i.test(text);
        }).forEach(function(l) { cloudLinks.push(l.url); });
    }
    // Add direct cloud links found on detail page
    directLinks.forEach(function(l) {
        if (/vcloud|hubcloud|pixeldrain|\.m3u8|\.mp4|\.mkv|r2\.dev/i.test(l.url) || /v-?cloud/i.test(l.text)) cloudLinks.push(l.url);
    });
    // dedupe
    var seen = {};
    return cloudLinks.filter(function(u) { if (seen[u]) return false; seen[u] = true; return true; });
}

function b64decodeSafe(s) {
    try {
        s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
        while (s.length % 4) s += '=';
        return atob(s);
    } catch (_) { return ''; }
}

async function resolveHubCloud(url, referer) {
    var out = [];
    if (/\.(mkv|mp4|m3u8)(\?|$)|\.r2\.dev|r2\.cloudflarestorage\.com/i.test(url)) return [{ url: url, label: 'Direct' }];
    if (/hubcloud\./i.test(url)) {
        var page = await getText(url, referer || '');
        if (!page) return out;
        var gx = decodeEntities((page.match(/https:\/\/gamerxyt\.com\/hubcloud\.php\?[^"'\s<>]+/i) || [])[0] || '');
        if (gx) {
            var g = await getText(gx, url);
            var anchors = g.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || [];
            for (var i = 0; i < anchors.length; i++) {
                var hm = anchors[i].match(/href=["']([^"']+)["']/i);
                if (!hm) continue;
                var href = decodeEntities(hm[1]);
                var text = anchors[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                if (/FSL|10Gbps|Download File|PixelDrain|Mega Server|FSLv2/i.test(text)) {
                    if (/10Gbps/i.test(text)) {
                        var final = await followRedirects(href, gx);
                        if (final && /\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(final)) out.push({ url: final, label: /10Gbps/i.test(text) ? '10Gbps' : 'Direct' });
                    } else if (/pixeldrain/i.test(href)) {
                        var pid = (href.match(/\/u\/([A-Za-z0-9]+)/) || [])[1];
                        if (pid) out.push({ url: 'https://pixeldrain.dev/api/file/' + pid + '?download', label: 'PixelDrain' });
                    } else if (/\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(href)) {
                        out.push({ url: href, label: /FSL/i.test(text) ? 'FSL Server' : 'Direct' });
                    }
                }
            }
        }
        if (!out.length) {
            var r2 = (page.match(/https?:\/\/[^"'\s<>]+\.r2\.cloudflarestorage\.com[^"'\s<>]*/i) || [])[0];
            if (r2) out.push({ url: r2, label: 'FSL Server' });
        }
        return out;
    }
    return out;
}

async function followRedirects(url, referer) {
    var cur = url;
    for (var hop = 0; hop < 5; hop++) {
        try {
            var res = await safeFetch(cur, {
                redirect: 'manual',
                headers: { 'User-Agent': UA, 'Referer': referer || '', 'Range': 'bytes=0-1023' }
            }, 5000);
            var loc = res.headers && (res.headers.get('location') || res.headers.get('Location'));
            if (loc) {
                try { cur = new URL(loc, cur).href; } catch (_) { cur = loc; }
                if (cur.indexOf('link=') >= 0) {
                    var m = cur.match(/[?&]link=([^&]+)/);
                    if (m) { try { cur = decodeURIComponent(m[1]); } catch (_) {} }
                }
                continue;
            }
            var ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
            if (res.status === 200 || res.status === 206 || /video|octet-stream|mpegurl|matroska|mp4/.test(ct)) {
                if (res.body && typeof res.body.cancel === 'function') { try { res.body.cancel(); } catch (_) {} }
                return cur;
            }
            return '';
        } catch (_) { return ''; }
    }
    return cur;
}

async function resolveVCloud(vurl, referer) {
    var out = [];
    if (!/vcloud|hubcloud/i.test(vurl)) return resolveHubCloud(vurl, referer);
    var page = await getText(vurl, referer || '');
    if (!page) return out;
    var base = baseOf(vurl);
    var link = '';
    if (/\/video\//i.test(vurl)) {
        var m = page.match(/<div[^>]*class=["'][^"']*vd[^"']*["'][^>]*>[\s\S]*?<center>[\s\S]*?<a[^>]+href=["']([^"']+)["']/i);
        if (m) link = decodeEntities(m[1]);
    } else {
        var dbl = page.match(/var\s+url\s*=\s*atob\s*\(\s*atob\s*\(\s*['"]([^'"]+)['"]\s*\)\s*\)/i);
        if (dbl) link = b64decodeSafe(b64decodeSafe(dbl[1]));
        if (!link) {
            var single = page.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i);
            if (single) link = decodeEntities(single[1]);
        }
    }
    link = String(link || '').trim();
    if (!link) return out;
    if (link.indexOf('//') === 0) link = 'https:' + link;
    else if (link.indexOf('/') === 0) link = base + link;
    else if (!/^https?:\/\//i.test(link)) link = base + '/' + link;
    if (/hubcloud\./i.test(link)) return resolveHubCloud(link, vurl);
    var doc = await getText(link, vurl);
    if (!doc) return out;
    var headerText = (doc.match(/<div[^>]*class=["'][^"']*card-header[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '';
    headerText = decodeEntities(headerText.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    var quality = qualityOf(headerText);
    var links = parseLinks(doc, baseOf(link) || base, function() { return true; });
    // Prefer anchors inside h2 / btn / known server labels
    for (var i = 0; i < links.length; i++) {
        var href = links[i].url, text = links[i].text;
        if (/FSL Server|FSLv2|Mega Server|Download File|PixelDrain|10Gbps|Gofile|BuzzServer/i.test(text) || /r2\.dev|r2\.cloudflarestorage|pixeldrain|\.mkv|\.mp4|\.m3u8/i.test(href)) {
            if (/FSL|Download File|FSLv2|Mega Server/i.test(text) && /\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(href)) {
                out.push({ url: href, label: /FSL/i.test(text) ? 'FSL Server' : 'Direct', quality: quality });
            } else if (/10Gbps/i.test(text)) {
                var final = await followRedirects(href, link);
                if (final && /\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(final)) out.push({ url: final, label: '10Gbps', quality: quality });
            } else if (/pixeldrain/i.test(href)) {
                var pid = (href.match(/\/u\/([A-Za-z0-9]+)/) || [])[1];
                if (pid) out.push({ url: 'https://pixeldrain.dev/api/file/' + pid + '?download', label: 'PixelDrain', quality: quality });
            } else if (/hubcloud/i.test(href)) {
                (await resolveHubCloud(href, link)).forEach(function(x) { x.quality = quality; out.push(x); });
            } else if (/\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(href)) {
                out.push({ url: href, label: 'Direct', quality: quality });
            }
        }
    }
    if (!out.length) {
        // scan raw doc for direct r2 links
        var r2s = doc.match(/https?:\/\/[^"'\s<>]+\.r2\.(?:dev|cloudflarestorage\.com)[^"'\s<>]*/gi) || [];
        r2s.forEach(function(u) { out.push({ url: decodeEntities(u), label: 'FSL Server', quality: quality }); });
    }
    var seen = {};
    return out.filter(function(x) { var k = x.url + '|' + x.quality; if (seen[k]) return false; seen[k] = true; return true; });
}

async function _getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1;
        var eNum = Number(episode) || 1;
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        var hosts = await resolveHosts();
        var queries = [meta.title, stripTitle(meta.title)];

        var streams = [], seenStream = {};
        var activeHosts = hosts.slice(0, 4);
        var hostItems = [];
        for (var qi = 0; qi < queries.length && !hostItems.length; qi++) {
            if (!queries[qi]) continue;
            var searched = await Promise.all(activeHosts.map(function(h) {
                return searchHost(h, queries[qi].trim(), 1).then(function(items) { return { host: h, items: items || [] }; }).catch(function() { return { host: h, items: [] }; });
            }));
            hostItems = searched.filter(function(x) { return x.items.length > 0; });
        }
        for (var hi = 0; hi < hostItems.length; hi++) {
            var host = hostItems[hi].host;
            var items = hostItems[hi].items;
            items.sort(function(a, b) { return scoreItem(b, meta, isMovie) - scoreItem(a, meta, isMovie); });

            for (var ci = 0; ci < items.length && ci < 2; ci++) {
                var detailHtml = await getText(items[ci].url, host + '/');
                if (!detailHtml || detailHtml.length < 1000) continue;
                if (detailHtml.indexOf('Just a moment') >= 0) continue;
                var cloudLinks = await collectDetailLinks(detailHtml, items[ci].url);
                if (!cloudLinks.length) continue;
                if (!isMovie && cloudLinks.length > 1) {
                    // TV episode pages list one V-Cloud link per quality/episode; try episode index window first
                    var startIdx = Math.min((eNum - 1), Math.max(cloudLinks.length - 1, 0));
                    // Keep all but prioritise likely episode matches
                    cloudLinks = cloudLinks.slice(startIdx).concat(cloudLinks.slice(0, startIdx));
                }
                for (var li = 0; li < cloudLinks.length && li < 6; li++) {
                    var vurl = cloudLinks[li];
                    var resolved = [];
                    try {
                        if (/vcloud/i.test(vurl)) resolved = await resolveVCloud(vurl, items[ci].url);
                        else if (/hubcloud/i.test(vurl)) resolved = await resolveHubCloud(vurl, items[ci].url);
                        else if (/\.(mkv|mp4|m3u8)|r2\.dev|r2\.cloudflarestorage/i.test(vurl)) resolved = [{ url: vurl, label: 'Direct', quality: qualityOf(vurl) }];
                    } catch (_) {}
                    for (var ri = 0; ri < resolved.length; ri++) {
                        var r = resolved[ri];
                        if (!r || !r.url || !/^https?:\/\//i.test(r.url)) continue;
                        var q = r.quality || 'Auto';
                        var key = r.url + '|' + q;
                        if (seenStream[key]) continue;
                        seenStream[key] = true;
                        var type = /\.m3u8(\?|$)/i.test(r.url) ? 'm3u8' : 'mp4';
                        var server = r.label || 'Direct';
                        var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
                        streams.push({
                            name: 'VegaMovies | ' + server + ' • [HIN] (' + q + ')',
                            title: isMovie
                                ? meta.title + ' (' + (meta.year || '2024') + ')' + ' [HIN] - VegaMovies ' + server + ' [' + q + ']'
                                : meta.title + ' ' + epTag + ' [HIN] - VegaMovies ' + server + ' [' + q + ']',
                            url: r.url,
                            quality: q,
                            type: type,
                            provider: 'vegamovies',
                            language: 'hin',
                            headers: { 'User-Agent': UA, 'Referer': detailUrlSafe(items[ci].url) }
                        });
                    }
                }
                if (streams.length) return streams;
            }
        }
        return streams;
    } catch (_) {
        return [];
    }
}

function detailUrlSafe(u) { return u; }

/* ---------- shared entry helpers ---------- */

var DEADLINE_MS = 20000;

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
            _getStreams(tmdbId, type, sNum, eNum, info),
            new Promise(function(resolve) { setTimeout(function() { resolve([]); }, DEADLINE_MS); })
        ]);
    } catch (_) {
        return [];
    }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
