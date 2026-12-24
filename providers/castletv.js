/**
 * CastleTV Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension CastleTvProvider (com.cncverse.CastleTvProvider).
 * Popup/donation code from the CloudStream plugin is intentionally omitted.
 *
 * API: https://api.hlowb.com
 *   key   GET  /v0.1/system/getSecurityKey/1 -> base64(data) + "T!BgJB" = AES-128 key/IV
 *   search GET /film-api/v1.1.0/movie/searchByKeyword?keyword=...
 *   detail GET /film-api/v1.9.9/movie?movieId= (seasons[] -> season movieId -> episodes[])
 *   video  POST /film-api/v2.0.1/movie/getVideo2 {movieId, episodeId, languageId, resolution 1..2,...}
 * All API responses except the security key are base64(AES-CBC/PKCS5) encrypted.
 */

/* =========================================================================
   CONFIG BLOCK: If the API changes host/package/key suffix, update ONLY here.
   ========================================================================= */
var HOSTS = ['https://api.hlowb.com'];
var PKG = 'com.external.castle';
var KEY_SUFFIX = 'T!BgJB';
var FALLBACK_KEY = 'ZkpBVG0qa2dmSg==';
var SIGN_KEY = 'ED0955EB04E67A1D9F3305B95454FED485261475';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var API_UA = 'okhttp/4.12.0';
var LINK_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
var keyCache = null;

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 8000;
    var timer;
    options = options || {};
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

function b64ToBytes(s) {
    s = String(s || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function bytesConcat(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0); out.set(b, a.length);
    return out;
}

async function getKey() {
    if (keyCache) return keyCache;
    var encoded = FALLBACK_KEY;
    try {
        var res = await safeFetch(HOSTS[0] + '/v0.1/system/getSecurityKey/1?channel=IndiaA&clientType=1&lang=en-US', {
            headers: { 'User-Agent': API_UA, 'Accept': 'application/json' }
        }, 6000);
        if (res && res.ok) {
            var j = await res.json();
            if (j && j.data) encoded = j.data;
        }
    } catch (_) {}
    var raw = b64ToBytes(encoded);
    var suffix = new Uint8Array(KEY_SUFFIX.length);
    for (var i = 0; i < KEY_SUFFIX.length; i++) suffix[i] = KEY_SUFFIX.charCodeAt(i);
    var key = bytesConcat(raw, suffix);
    if (key.length < 16) {
        var padded = new Uint8Array(16);
        padded.set(key, 0);
        key = padded;
    } else if (key.length > 16) {
        key = key.slice(0, 16);
    }
    keyCache = key;
    return key;
}

async function decryptPayload(body, key) {
    try {
        var raw = b64ToBytes(body);
        var subtle = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto.subtle : globalThis.crypto.subtle;
        var ck = await subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['decrypt']);
        var dec = await subtle.decrypt({ name: 'AES-CBC', iv: key }, ck, raw);
        var text = new TextDecoder().decode(dec);
        var starts = [text.indexOf('{'), text.indexOf('[')].filter(function(x) { return x >= 0; });
        if (!starts.length) return null;
        var start = Math.min.apply(null, starts);
        var ends = [text.lastIndexOf('}'), text.lastIndexOf(']')].filter(function(x) { return x >= start; });
        if (!ends.length) return null;
        return text.slice(start, Math.max.apply(null, ends) + 1);
    } catch (_) { return null; }
}

async function decodeResponse(text, key) {
    // Some endpoints return an outer JSON envelope {code,msg,data:"<cipher>"};
    // search/detail/video return the cipher text directly.
    try {
        var direct = JSON.parse(text);
        if (direct && typeof direct === 'object') {
            if (typeof direct.data === 'string' && direct.data.length > 20) {
                var inner = await decryptPayload(direct.data, key);
                if (inner) return JSON.parse(inner);
            }
            return direct;
        }
    } catch (_) {}
    var jsonText = await decryptPayload(text, key);
    if (!jsonText) return null;
    try { return JSON.parse(jsonText); } catch (_) { return null; }
}

async function apiGet(pathWithQuery, timeoutMs) {
    var key = await getKey();
    var url = HOSTS[0] + pathWithQuery;
    var res = await safeFetch(url, {
        headers: { 'User-Agent': API_UA, 'Accept': 'application/json' }
    }, timeoutMs || 8000);
    if (!res || !res.ok) return null;
    var text = await res.text();
    if (!text) return null;
    return await decodeResponse(text, key);
}

async function apiPost(pathWithQuery, body, timeoutMs) {
    var key = await getKey();
    var url = HOSTS[0] + pathWithQuery;
    var res = await safeFetch(url, {
        method: 'POST',
        headers: {
            'User-Agent': API_UA,
            'Accept': 'application/json',
            'Content-Type': 'application/json; charset=utf-8'
        },
        body: body
    }, timeoutMs || 8000);
    if (!res || !res.ok) return null;
    var text = await res.text();
    if (!text) return null;
    return await decodeResponse(text, key);
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/\((19|20)\d{2}\)/g, '').replace(/\([^)]*\)/g, '').trim(); }
function yearOfMillis(ms) { if (!ms || ms <= 0) return ''; var y = new Date(Number(ms)).getFullYear(); return isFinite(y) ? String(y) : ''; }

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || '';
    var origTitle = extraArgs.originalTitle || '';
    if (!title && tmdbId) {
        var type = mediaType === 'movie' ? 'movie' : 'tv';
        try {
            var res = await safeFetch(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', { headers: { 'User-Agent': LINK_UA } }, 4000);
            if (res && res.ok) {
                var data = await res.json();
                title = data.title || data.name || '';
                origTitle = data.original_title || data.original_name || '';
                year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
            }
        } catch (_) {}
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '' };
}

function scoreRow(row, meta, isMovie) {
    var rt = normalize(row.title);
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (rt && tt && rt === tt) score += 100;
    else if (rt && tt && (rt.indexOf(tt) >= 0 || tt.indexOf(rt) >= 0)) score += 55;
    if (ot && rt && rt.indexOf(ot) >= 0) score += 35;
    var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
    var hits = 0;
    tw.forEach(function(w) { if (rt.indexOf(w) >= 0) hits++; });
    if (tw.length) score += Math.round(35 * hits / tw.length);
    var ry = yearOfMillis(row.publishTime);
    if (meta.year && ry) score += ry === String(meta.year) ? 30 : (Math.abs(parseInt(ry, 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var rowIsSeries = Number(row.movieType) !== 2;
    if (isMovie && !rowIsSeries) score += 15;
    if (!isMovie && rowIsSeries) score += 15;
    return score;
}

function qualityFromResolution(res) {
    return { 1: '480p', 2: '720p', 3: '1080p', 4: '4K 2160p' }[res] || 'Auto';
}

function qualityFromUrl(url, res) {
    var m = String(url || '').match(/\/(\d{3,4})(?:\/|_)/);
    if (m && Number(m[1]) >= 144 && Number(m[1]) <= 4320) {
        var h = Number(m[1]);
        if (h >= 2000) return '4K 2160p';
        if (h >= 1300) return '1440p';
        return h + 'p';
    }
    return qualityFromResolution(res);
}

function trackLabel(track) {
    return String((track && (track.languageName || track.abbreviate)) || 'Original');
}

async function fetchVideoData(movieId, episodeId, languageId, resolution) {
    var body = JSON.stringify({
        mode: '1',
        appMarket: 'GuanWang',
        clientType: '1',
        woolUser: 'false',
        apkSignKey: SIGN_KEY,
        androidVersion: '13',
        languageId: languageId === null || languageId === undefined ? undefined : String(languageId),
        movieId: String(movieId),
        episodeId: String(episodeId),
        isNewUser: 'true',
        resolution: String(resolution),
        packageName: PKG
    });
    var resp = await apiPost('/film-api/v2.0.1/movie/getVideo2?clientType=1&packageName=' + PKG + '&channel=IndiaA&lang=en-US', body, 8500);
    if (!resp || (typeof resp.code === 'number' && resp.code !== 200)) return null;
    return resp.data || null;
}

async function collectTrackStreams(movieId, episodeId, languageId, label, meta, isSeries, sNum, eNum) {
    var out = [];
    var resolutions = [1, 2];
    var results = await Promise.all(resolutions.map(function(res) {
        return fetchVideoData(movieId, episodeId, languageId, res).then(function(v) {
            return { res: res, video: v };
        }).catch(function() { return { res: res, video: null }; });
    }));
    var subtitles = [], seenSubs = {};
    for (var i = 0; i < results.length; i++) {
        var video = results[i].video;
        if (!video || video.isPreview === true || video.permissionDenied === true) continue;
        var url = String(video.videoUrl || '');
        if (!/^https?:\/\//i.test(url)) continue;
        var quality = qualityFromUrl(url, results[i].res);
        var type = /\.m3u8(\?|$)/i.test(url) ? 'm3u8' : 'mp4';
        var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
        out.push({
            name: 'CastleTV | ' + label + ' • (' + quality + ')',
            title: isSeries
                ? meta.title + ' ' + epTag + ' [' + label + '] - CastleTV [' + quality + ']'
                : meta.title + ' (' + (meta.year || '2024') + ') [' + label + '] - CastleTV [' + quality + ']',
            url: url,
            quality: quality,
            type: type,
            provider: 'castletv',
            language: label,
            headers: { 'User-Agent': LINK_UA, 'Referer': HOSTS[0] }
        });
        var subs = Array.isArray(video.subtitles) ? video.subtitles : [];
        for (var si = 0; si < subs.length; si++) {
            var su = String((subs[si] && subs[si].url) || '');
            if (!/^https?:\/\//i.test(su) || seenSubs[su]) continue;
            seenSubs[su] = true;
            subtitles.push({ url: su, lang: String(subs[si].title || subs[si].abbreviate || 'Unknown') });
        }
    }
    if (subtitles.length) out.forEach(function(s) { s.subtitles = subtitles; });
    return out;
}

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Math.max(1, Number(season) || 1);
        var eNum = Math.max(1, Number(episode) || 1);
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);

        // 1. Search catalogue.
        var rows = [];
        var queries = [meta.title, stripTitle(meta.title)];
        var seenQ = {};
        for (var qi = 0; qi < queries.length && !rows.length; qi++) {
            var query = String(queries[qi] || '').trim();
            if (!query || seenQ[query.toLowerCase()]) continue;
            seenQ[query.toLowerCase()] = true;
            var sr = await apiGet('/film-api/v1.1.0/movie/searchByKeyword?channel=IndiaA&clientType=1&clientType=1&keyword=' + encodeURIComponent(query) + '&lang=en-US&mode=1&packageName=' + PKG + '&page=1&size=30', 7500);
            var sd = sr && sr.data ? sr.data : null;
            if (sd && Array.isArray(sd.rows)) rows = sd.rows.filter(function(r) { return r && r.id && r.title; });
        }
        if (!rows.length) return [];
        rows.sort(function(a, b) { return scoreRow(b, meta, isMovie) - scoreRow(a, meta, isMovie); });
        var best = rows[0];
        var mainId = String(best.id).trim();

        // 2. Load movie / series detail.
        var detResp = await apiGet('/film-api/v1.9.9/movie?channel=IndiaA&clientType=1&clientType=1&lang=en-US&movieId=' + encodeURIComponent(mainId) + '&packageName=' + PKG, 7500);
        var detail = detResp && detResp.data ? detResp.data : null;
        if (!detail) return [];

        var videoMovieId = String(detail.id || mainId).trim();
        var episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
        var seasons = Array.isArray(detail.seasons) ? detail.seasons : [];
        var isSeries = seasons.length > 0 || Number(best.movieType) !== 2 || Number(detail.movieType) !== 2;

        // 3. Pick season + episode.
        var epObj = null;
        if (isSeries && seasons.length) {
            var seasonObj = seasons.find(function(s) { return Number(s.number) === sNum; }) || seasons[0];
            if (seasonObj && seasonObj.movieId) {
                videoMovieId = String(seasonObj.movieId).trim();
                var sResp = await apiGet('/film-api/v1.9.9/movie?channel=IndiaA&clientType=1&clientType=1&lang=en-US&movieId=' + encodeURIComponent(videoMovieId) + '&packageName=' + PKG, 7500);
                var seasonDetail = sResp && sResp.data ? sResp.data : null;
                if (seasonDetail) {
                    videoMovieId = String(seasonDetail.id || videoMovieId).trim();
                    episodes = Array.isArray(seasonDetail.episodes) ? seasonDetail.episodes : episodes;
                }
            }
        }
        epObj = episodes.find(function(e) { return Number(e.number) === eNum; }) || episodes[eNum - 1] || episodes[0];
        if (!epObj) return [];
        var episodeId = String(epObj.id || '0').trim();

        // 4. Resolve every audio track.
        var tracks = Array.isArray(epObj.tracks) ? epObj.tracks.filter(function(t) { return t; }) : [];
        var hasIndividual = tracks.some(function(t) { return t.existIndividualVideo === true; });
        var streams = [];

        if (hasIndividual) {
            var chunks = await Promise.all(tracks.map(function(t) {
                var label = trackLabel(t);
                return collectTrackStreams(videoMovieId, episodeId, t.languageId, label, meta, isSeries, sNum, eNum)
                    .catch(function() { return []; });
            }));
            chunks.forEach(function(chunk) { streams = streams.concat(chunk); });
        } else if (tracks.length) {
            var labels = tracks.map(trackLabel).filter(function(x, i, a) { return x && a.indexOf(x) === i; });
            var langLabel = labels.length ? labels.join(', ') : 'Original';
            var firstTrack = tracks[0];
            streams = await collectTrackStreams(videoMovieId, episodeId, firstTrack.languageId, langLabel, meta, isSeries, sNum, eNum);
        } else {
            streams = await collectTrackStreams(videoMovieId, episodeId, null, 'Original', meta, isSeries, sNum, eNum);
        }

        // 5. Deduplicate by URL + language and keep order.
        var seen = {}, finalStreams = [];
        for (var i = 0; i < streams.length; i++) {
            var k = streams[i].url + '|' + streams[i].language;
            if (seen[k]) continue;
            seen[k] = true;
            finalStreams.push(streams[i]);
        }
        return finalStreams;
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
