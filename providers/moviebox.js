/*
 * MovieBox India provider for Nuvio Mobile (Kotlin Multiplatform / QuickJS).
 * Ported from the supplied CloudStream MovieBoxProvider.kt.
 * The provider is stream-only: Nuvio supplies TMDB ID + media type + episode.
 */

var MB = (function () {
  'use strict';

  var API = 'https://api3.aoneroom.com';
  var API_HOSTS = [
    API,
    'https://api6.aoneroom.com',
    'https://api5.aoneroom.com',
    'https://api4.aoneroom.com',
    'https://api4sg.aoneroom.com'
  ];
  var TOKEN_URL = 'https://apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=4516404531735022304&page=1&perPage=1';
  var H5_API = 'https://h5-api.aoneroom.com';
  var H5_WEB_HOSTS = [
    'https://movie-box.co',
    'https://moviebox.ph',
    'https://movieboxonline.net',
    'https://movieboxhd.net'
  ];
  var SECRET_B64 = 'NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw==';
  var JSON_TYPE = 'application/json';
  var UA_APP = 'com.community.mbox.in/50020126 (Linux; U; Android 14; en_IN; Pixel 8; Build/UD1A.230803.041; Cronet/145.0.7582.0)';
  var UA_WEB = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36';
  var CLIENT_INFO = JSON.stringify({
    package_name: 'com.community.mbox.in', version_name: '4.0.02.0831.03',
    version_code: 50020126, os: 'android', os_version: '14', install_ch: 'official',
    device_id: '7f3c9a2b5d8e4f10a6c1b9d2e3f40758', install_store: 'official',
    gaid: '1b2212c1-dadf-43c3-a0c8-bd6ce48ae22d', brand: 'Google', model: 'Pixel 8',
    system_language: 'en', net: 'NETWORK_WIFI', region: 'IN', timezone: 'Asia/Calcutta', sp_code: ''
  });
  var WEB_CLIENT_INFO = '{"timezone":"Asia/Calcutta"}';
  var guestToken = null;
  var tokenAt = 0;
  var h5Host = null;
  var secretKey = null;

  function log() { try { console.log.apply(console, ['[MovieBox]'].concat([].slice.call(arguments))); } catch (_) {} }
  function md5Hex(value) { return CryptoJS.MD5(String(value)).toString(CryptoJS.enc.Hex); }
  function getSecret() {
    if (!secretKey) secretKey = CryptoJS.enc.Base64.parse(atob(SECRET_B64));
    return secretKey;
  }
  function canonicalPath(pathWithQuery) {
    var q = pathWithQuery.indexOf('?');
    if (q < 0) return pathWithQuery;
    var base = pathWithQuery.slice(0, q);
    var pairs = pathWithQuery.slice(q + 1).split('&').filter(Boolean).map(function (part) {
      var decoded = decodeURIComponent(part.replace(/\+/g, ' '));
      return { key: decoded.split('=')[0], value: decoded };
    }).sort(function (a, b) { return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0); });
    return base + '?' + pairs.map(function (p) { return p.value; }).join('&');
  }
  function signature(method, accept, contentType, path, body, ms) {
    var hasBody = body !== null && body !== undefined;
    var bodyText = hasBody ? String(body) : '';
    var bodyLength = hasBody ? new TextEncoder().encode(bodyText).length : '';
    var hashed = hasBody ? md5Hex(bodyText.slice(0, 102400)) : '';
    var canonical = [String(method).toUpperCase(), accept, contentType, bodyLength, String(ms), hashed, canonicalPath(path)].join('\n');
    return String(ms) + '|2|' + CryptoJS.HmacMD5(canonical, getSecret()).toString(CryptoJS.enc.Base64);
  }
  function appHeaders(method, accept, contentType, path, body, ms, token) {
    var headers = {
      'user-agent': UA_APP,
      'accept': accept,
      'content-type': contentType,
      'connection': 'keep-alive',
      'x-client-token': String(ms) + ',' + md5Hex(String(ms).split('').reverse().join('')),
      'x-tr-signature': signature(method, accept, contentType, path, body, ms),
      'x-client-info': CLIENT_INFO,
      'x-client-status': '0',
      'x-play-mode': '2'
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    return headers;
  }
  function responseHeader(response, name) {
    try { return response && response.headers ? response.headers.get(name) : null; } catch (_) { return null; }
  }
  function absorbToken(response) {
    var raw = responseHeader(response, 'x-user');
    if (!raw) return;
    try {
      var token = JSON.parse(raw).token;
      if (token) { guestToken = String(token); tokenAt = Date.now(); }
    } catch (_) {}
  }
  async function fetchResponse(url, options, retries) {
    var last;
    for (var i = 0; i <= (retries || 0); i++) {
      try {
        var r = await fetch(url, options || {});
        return r;
      } catch (e) {
        last = e;
        if (i < (retries || 0)) await new Promise(function (resolve) { setTimeout(resolve, 220); });
      }
    }
    if (last) throw last;
    return null;
  }
  async function ensureToken(force) {
    if (!force && guestToken && Date.now() - tokenAt < 3600000) return guestToken;
    var ms = Date.now();
    var path = TOKEN_URL.substring(TOKEN_URL.indexOf('inmoviebox.com') + 'inmoviebox.com'.length);
    var response = await fetchResponse(TOKEN_URL, { method: 'GET', headers: appHeaders('GET', JSON_TYPE, JSON_TYPE, path, null, ms, null) }, 1);
    if (response) absorbToken(response);
    return guestToken;
  }
  async function apiGetAt(host, path, allowRetry) {
    var token = await ensureToken(false);
    var ms = Date.now();
    var response;
    try {
      response = await fetchResponse(host + path, { method: 'GET', headers: appHeaders('GET', JSON_TYPE, JSON_TYPE, path, null, ms, token) }, 1);
    } catch (_) { return null; }
    if (!response) return null;
    absorbToken(response);
    if (response.status === 200) {
      try { return await response.json(); } catch (_) { return null; }
    }
    if (allowRetry !== false && [401, 403, 407, 441].indexOf(response.status) >= 0) {
      await ensureToken(true);
      return apiGetAt(host, path, false);
    }
    return null;
  }
  async function apiGet(path) { return apiGetAt(API, path, true); }
  async function apiPost(path, body, allowRetry) {
    var token = await ensureToken(false);
    var ms = Date.now();
    var contentType = 'application/json; charset=utf-8';
    var response;
    try {
      response = await fetchResponse(API + path, {
        method: 'POST',
        headers: appHeaders('POST', JSON_TYPE, contentType, path, body, ms, token),
        body: body
      }, 1);
    } catch (_) { return null; }
    if (!response) return null;
    absorbToken(response);
    if (response.status === 200) {
      try { return await response.json(); } catch (_) { return null; }
    }
    if (allowRetry !== false && [401, 403, 407, 441].indexOf(response.status) >= 0) {
      await ensureToken(true);
      return apiPost(path, body, false);
    }
    return null;
  }
  async function dataOf(path) {
    var result = await apiGet(path);
    return result && result.data ? result.data : null;
  }
  function arr(obj, key) { return obj && Array.isArray(obj[key]) ? obj[key] : []; }
  function cleanText(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function similarity(a, b) {
    var x = cleanText(a), y = cleanText(b);
    if (!x || !y) return 0;
    if (x === y) return 100;
    if (x.indexOf(y) >= 0 || y.indexOf(x) >= 0) return 85;
    var xs = x.split(' '), ys = y.split(' '), hit = 0;
    xs.forEach(function (w) { if (w.length > 1 && ys.indexOf(w) >= 0) hit++; });
    return Math.round(70 * hit / Math.max(xs.length, ys.length));
  }
  function isIndian(subject) {
    return String(subject.countryIso || '').toUpperCase() === 'IN' || String(subject.countryName || '').toLowerCase() === 'india';
  }
  function isSupportedSubject(subject) {
    var t = Number(subject.subjectType || 1);
    return [1, 2, 5, 7].indexOf(t) >= 0 && subject.hasResource !== false && isIndian(subject);
  }
  /*
   * TMDB key resolution.
   *  - Nuvio Mobile injects the key as the global TMDB_API_KEY.
   *  - Euthopiar exposes the same key through the host function __get_tmdb_api_key().
   *  - If neither is available, the host-supplied title in the call args is used instead
   *    of guessing one (the title is metadata the host already resolved, not a guess).
   */
  function resolveTmdbKey() {
    try {
      if (typeof TMDB_API_KEY !== 'undefined' && TMDB_API_KEY) return String(TMDB_API_KEY);
      if (typeof globalThis !== 'undefined' && globalThis.TMDB_API_KEY) return String(globalThis.TMDB_API_KEY);
      if (typeof __get_tmdb_api_key === 'function') {
        var injected = __get_tmdb_api_key();
        if (injected) return String(injected);
      }
    } catch (_) {}
    return '';
  }
  function suppliedMetadata(mediaType, extra) {
    if (!extra) return null;
    var title = extra.title || extra.originalTitle || extra.englishTitle || extra.romajiTitle;
    if (!title) return null;
    var year = Number(extra.year || extra.seasonYear || 0) || 0;
    var date = year ? String(year) + '-01-01' : '';
    if (String(mediaType).toLowerCase() === 'tv') return { name: String(title), first_air_date: date };
    return { title: String(title), release_date: date };
  }
  async function tmdbDetails(tmdbId, mediaType, extra) {
    var kind = String(mediaType).toLowerCase() === 'tv' ? 'tv' : 'movie';
    var key = resolveTmdbKey();
    if (key) {
      var url = 'https://api.themoviedb.org/3/' + kind + '/' + encodeURIComponent(tmdbId) + '?api_key=' + encodeURIComponent(key) + '&language=en-US';
      var r = await fetchResponse(url, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': UA_WEB } }, 1);
      if (r && r.ok) {
        try { return await r.json(); } catch (_) {}
      }
      log('TMDB lookup unavailable, using host-supplied title');
    }
    var supplied = suppliedMetadata(mediaType, extra);
    if (supplied) return supplied;
    throw new Error('TMDB API key is not configured and the host supplied no title');
  }
  async function findSubject(tmdbId, mediaType, meta) {
    meta = meta || await tmdbDetails(tmdbId, mediaType);
    var title = meta.title || meta.name || meta.original_title || meta.original_name;
    if (!title) throw new Error('TMDB title is empty');
    var body = JSON.stringify({ page: 1, perPage: 20, keyword: title });
    var result = await apiPost('/wefeed-mobile-bff/subject-api/search/v2', body, true);
    var data = result && result.data;
    if (!data) throw new Error('MovieBox search API returned no data');
    var subjects = [];
    if (Array.isArray(data.results)) {
      data.results.forEach(function (group) { subjects = subjects.concat(arr(group, 'subjects')); });
    } else subjects = arr(data, 'items');
    var wantedYear = String(meta.release_date || meta.first_air_date || '').slice(0, 4);
    var expectedSeries = String(mediaType).toLowerCase() === 'tv';
    var candidates = subjects.filter(isSupportedSubject).map(function (s) {
      var score = similarity(title, s.title || s.name);
      var year = String(s.releaseDate || '').slice(0, 4);
      if (wantedYear && year && wantedYear === year) score += 12;
      if ((Number(s.subjectType) === 2) === expectedSeries) score += 8;
      return { item: s, score: score };
    }).sort(function (a, b) { return b.score - a.score; });
    if (!candidates.length || candidates[0].score < 28) throw new Error('No matching Indian MovieBox title found for: ' + title);
    log('Matched', title, '=>', candidates[0].item.title || candidates[0].item.name, 'score', candidates[0].score);
    return candidates[0].item;
  }
  async function h5Get(host, path, referer) {
    var headers = {
      Accept: JSON_TYPE, 'User-Agent': UA_WEB, Referer: referer || host + '/', Origin: host,
      'x-client-info': WEB_CLIENT_INFO, 'x-request-lang': 'en',
      'x-vip-restrict': '0', 'x-no-high-risk-restrict': '0', 'x-source': ''
    };
    try {
      var response = await fetchResponse(host + '/wefeed-h5api-bff/' + path, { method: 'GET', headers: headers }, 1);
      if (!response || response.status !== 200) return null;
      return await response.json();
    } catch (_) { return null; }
  }
  function h5Hosts(origin) {
    var hosts = [];
    if (h5Host) hosts.push(h5Host);
    hosts.push(H5_API);
    if (origin) hosts.push(origin);
    hosts = hosts.concat(H5_WEB_HOSTS);
    return hosts.filter(function (v, i, a) { return a.indexOf(v) === i; });
  }
  async function getH5Subject(subjectId, origin) {
    var hosts = h5Hosts(origin || H5_API);
    for (var i = 0; i < hosts.length; i++) {
      var response = await h5Get(hosts[i], 'detail?subjectId=' + encodeURIComponent(subjectId), hosts[i] + '/');
      var subject = response && response.data && response.data.subject;
      if (subject) { h5Host = hosts[i]; return subject; }
    }
    return null;
  }
  async function fetchDubPaths(origin, detailPath) {
    if (!detailPath) return {};
    var hosts = h5Hosts(origin);
    for (var i = 0; i < hosts.length; i++) {
      var response = await h5Get(hosts[i], 'detail?detailPath=' + encodeURIComponent(detailPath), hosts[i] + '/');
      var dubs = response && response.data && response.data.subject && response.data.subject.dubs;
      if (Array.isArray(dubs)) {
        var map = {};
        dubs.forEach(function (d) { if (d.subjectId && d.detailPath) map[String(d.subjectId)] = d.detailPath; });
        return map;
      }
    }
    return {};
  }
  function hasH5Streams(data) {
    return ['dash', 'hls', 'streams'].some(function (k) { return Array.isArray(data && data[k]) && data[k].length > 0; });
  }
  async function h5PlayAt(origin, audio, season, episode) {
    var query = 'subject/play?subjectId=' + encodeURIComponent(audio.subjectId) + '&se=' + season + '&ep=' + episode +
      '&detailPath=' + encodeURIComponent(audio.detailPath) +
      '&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1';
    var refererPath = 'movies/' + audio.detailPath + '?id=' + encodeURIComponent(audio.subjectId) +
      '&type=/movie/detail&detailSe=&detailEp=&lang=en';
    var hosts = h5Hosts(origin);
    for (var i = 0; i < hosts.length; i++) {
      var data = await h5Get(hosts[i], query, hosts[i] + '/' + refererPath);
      data = data && data.data;
      if (data && hasH5Streams(data)) { h5Host = hosts[i]; return data; }
    }
    return null;
  }
  async function h5Play(origin, audio, season, episode) {
    var data = await h5PlayAt(origin, audio, season, episode);
    if (data) return data;
    if (season === 0 && episode === 0) return h5PlayAt(origin, audio, 1, 1);
    return null;
  }
  function base64UrlDecode(input) {
    try {
      var std = String(input).replace(/-/g, '+').replace(/_/g, '/');
      while (std.length % 4) std += '=';
      return atob(std);
    } catch (_) { return null; }
  }
  function extractPolicyResource(signCookie) {
    if (!signCookie) return null;
    var match = /Edge-Cache-Cookie=urlprefix=([^:\s;]+)/.exec(signCookie);
    if (match) {
      var decoded = base64UrlDecode(match[1]);
      if (decoded) return decoded.replace(/[\/*]+$/, '') + '/index.mpd';
    }
    match = /CloudFront-Policy=([^;]+)/.exec(signCookie);
    if (!match) return null;
    var raw = match[1];
    var normalized = raw.replace(/-/g, '+').replace(/~/g, '/').replace(/_/g, '=');
    var policyText = base64UrlDecode(normalized) || base64UrlDecode(raw);
    if (!policyText) return null;
    try {
      var policy = JSON.parse(policyText);
      var resource = policy && policy.Statement && policy.Statement[0] && policy.Statement[0].Resource;
      if (!resource) return null;
      var trimmed = String(resource).replace(/[\/*]+$/, '');
      return /\.mpd$/i.test(trimmed) ? trimmed : trimmed + '/index.mpd';
    } catch (_) { return null; }
  }
  function isDecoy(node, url) {
    var lower = String(url || '').toLowerCase();
    return lower.indexOf('/preview/') >= 0 || lower.indexOf('b164fbfb4347792950bdfbfb563d39d9') >= 0 ||
      lower.indexOf('macdn.aoneroom.com/other/') >= 0 || (Number(node.duration || 0) > 0 && Number(node.duration) <= 300);
  }
  function isPlayable(url) {
    var lower = String(url || '').toLowerCase();
    return /^https?:\/\//i.test(url) && lower.indexOf('macdn.aoneroom.com/other/') < 0 &&
      lower.indexOf('placeholder') < 0 && lower.indexOf('anti_piracy') < 0 && lower.indexOf('antipiracy') < 0;
  }
  function quality(node) {
    var resolutions = String(node.resolutions || '');
    var values = ['2160', '1440', '1080', '720', '480', '360', '240'];
    for (var i = 0; i < values.length; i++) if (resolutions.indexOf(values[i]) >= 0) return values[i] + 'p';
    return 'Auto';
  }
  function streamType(format, url) {
    var f = String(format || '').toLowerCase(), u = String(url || '').toLowerCase();
    if (f === 'dash' || u.indexOf('.mpd') >= 0) return 'dash';
    if (f === 'hls' || u.indexOf('.m3u8') >= 0) return 'm3u8';
    return 'mp4';
  }
  function streamResult(label, node, format, origin, nativeMode) {
    var rawUrl = String(node.url || '');
    if (!isPlayable(rawUrl) || (nativeMode && isDecoy(node, rawUrl))) return null;
    var signCookie = String(node.signCookie || '');
    var url = nativeMode ? (extractPolicyResource(signCookie) || rawUrl) : rawUrl;
    var type = streamType(format || node.format, url);
    var headers = { 'User-Agent': UA_WEB };
    if (!nativeMode) {
      headers.Referer = (origin || H5_API) + '/';
      headers.Origin = origin || H5_API;
    }
    if (signCookie) headers[String(node.signHeaderKey || (nativeMode ? 'Cookie' : 'X-MB-Token'))] = signCookie;
    return {
      name: 'MovieBox',
      title: 'MovieBox ' + label + ' ' + quality(node) + ' (' + type.toUpperCase() + ')',
      url: url,
      quality: quality(node),
      type: type,
      language: label,
      headers: headers
    };
  }
  async function fetchCaptions(subjectId, streamId) {
    if (!streamId) return [];
    var paths = [
      '/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId=' + encodeURIComponent(subjectId) + '&streamId=' + encodeURIComponent(streamId),
      '/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=' + encodeURIComponent(subjectId) + '&resourceId=' + encodeURIComponent(streamId) + '&episode=0'
    ];
    var out = [];
    for (var i = 0; i < paths.length; i++) {
      var data = await dataOf(paths[i]);
      arr(data, 'extCaptions').forEach(function (caption) {
        var url = String(caption.url || '');
        if (!/^https?:\/\//i.test(url)) return;
        out.push({ url: url, language: caption.lanName || caption.lan || caption.language || 'Unknown', name: caption.lanName || caption.lan || 'MovieBox subtitle' });
      });
    }
    return out;
  }
  async function fetchNativeStreams(subjectId, season, episode) {
    var paths = ['play-info/v2', 'play-info'];
    for (var p = 0; p < paths.length; p++) {
      var query = '/wefeed-mobile-bff/subject-api/' + paths[p] + '?subjectId=' + encodeURIComponent(subjectId) + '&se=' + season + '&ep=' + episode;
      for (var h = 0; h < API_HOSTS.length; h++) {
        var data = await apiGetAt(API_HOSTS[h], query, true);
        var streams = data && data.data && arr(data.data, 'streams');
        if (streams && streams.length) return streams;
        data = await apiGetAt(API_HOSTS[h], query + '&isVip=true', true);
        streams = data && data.data && arr(data.data, 'streams');
        if (streams && streams.length) return streams;
      }
    }
    return [];
  }
  function uniqueAudios(subject, subjectId, detailPath, dubPaths) {
    var audios = [{ subjectId: String(subjectId), label: 'Original', detailPath: detailPath }];
    arr(subject, 'dubs').forEach(function (dub) {
      var sid = String(dub.subjectId || '');
      if (!sid || sid === String(subjectId)) return;
      var label = String(dub.lanName || 'Audio').replace(/dub/ig, 'Audio') || 'Audio';
      audios.push({ subjectId: sid, label: label, detailPath: dubPaths[sid] || detailPath });
    });
    var seen = {};
    return audios.filter(function (a) { if (seen[a.subjectId]) return false; seen[a.subjectId] = true; return true; });
  }

  async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    var results = [];
    var seenUrls = {};
    var captionsByPair = {};
    try {
      var meta = await tmdbDetails(tmdbId, mediaType, extraArgs);
      var match = await findSubject(tmdbId, mediaType, meta);
      var subjectId = String(match.subjectId || '');
      if (!subjectId) throw new Error('MovieBox search result has no subjectId');
      var subject = await dataOf('/wefeed-mobile-bff/subject-api/get?subjectId=' + encodeURIComponent(subjectId));
      if (!subject) subject = await getH5Subject(subjectId, H5_API);
      if (!subject) throw new Error('MovieBox detail lookup failed');
      var h5Subject = await getH5Subject(subjectId, H5_API);
      if (h5Subject) subject = Object.assign({}, subject, h5Subject);
      var detailUrl = String(subject.detailUrl || '');
      var origin = H5_API;
      var detailPath = '';
      if (detailUrl) {
        var originMatch = /^(https?:\/\/[^/]+)/i.exec(detailUrl);
        if (originMatch) origin = originMatch[1];
        detailPath = detailUrl.substring(detailUrl.lastIndexOf('/') + 1);
      }
      if (!detailPath && subject.detailPath) detailPath = String(subject.detailPath);
      if (!detailPath) {
        var fallbackSubject = h5Subject || await getH5Subject(subjectId, origin);
        if (fallbackSubject && fallbackSubject.detailPath) detailPath = String(fallbackSubject.detailPath);
      }
      if (!detailPath) detailPath = subjectId;
      var s = Number(season || 0), e = Number(episode || 0);
      if (String(mediaType).toLowerCase() === 'tv' && (!s || !e)) { s = s || 1; e = e || 1; }
      var dubPaths = await fetchDubPaths(origin, detailPath);
      var audios = uniqueAudios(subject, subjectId, detailPath, dubPaths);
      // Original audio first; all language variants are then attempted with bounded parallelism.
      for (var a = 0; a < audios.length; a++) {
        var audio = audios[a];
        var play = await h5Play(origin, audio, s, e);
        if (!play) continue;
        var groups = [['dash', 'DASH'], ['hls', 'HLS'], ['streams', '']];
        groups.forEach(function (group) {
          arr(play, group[0]).forEach(function (node) {
            var url = String(node.url || '');
            if (!url || seenUrls[url]) return;
            var fmt = group[1] || node.format || 'MP4';
            var item = streamResult(audio.label, node, fmt, h5Host || origin, false);
            if (item) {
              seenUrls[url] = true;
              results.push(item);
              if (node.id) captionsByPair[audio.subjectId + '|' + String(node.id)] = { subjectId: audio.subjectId, streamId: String(node.id), item: item };
            }
          });
        });
      }
      // Native mobile API fallback is only used when H5 produced no playable links.
      if (!results.length) {
        for (var n = 0; n < audios.length; n++) {
          var nativeAudio = audios[n];
          var nativeStreams = await fetchNativeStreams(nativeAudio.subjectId, s, e);
          nativeStreams.forEach(function (node) {
            var raw = String(node.url || '');
            if (!raw || seenUrls[raw]) return;
            var item = streamResult(nativeAudio.label, node, node.format || 'MP4', origin, true);
            if (item) {
              seenUrls[raw] = true;
              results.push(item);
              if (node.id) captionsByPair[nativeAudio.subjectId + '|' + String(node.id)] = { subjectId: nativeAudio.subjectId, streamId: String(node.id), item: item };
            }
          });
        }
      }
      var pairs = Object.keys(captionsByPair);
      for (var c = 0; c < pairs.length; c++) {
        var pair = captionsByPair[pairs[c]];
        var subs = await fetchCaptions(pair.subjectId, pair.streamId);
        if (subs.length) pair.item.subtitles = subs;
      }
      log('Resolved', results.length, 'streams for', meta.title || meta.name || tmdbId);
      return results;
    } catch (error) {
      log('getStreams failed:', error && error.message ? error.message : error);
      return results;
    }
  }

  return { getStreams: getStreams };
}());

module.exports.getStreams = MB.getStreams;
