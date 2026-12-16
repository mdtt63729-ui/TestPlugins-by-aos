// Node-only smoke harness. The production provider does not import Node modules.
const crypto = require('crypto');
const path = require('path');
global.TMDB_API_KEY = 'test-key';
global.CryptoJS = {
  enc: {
    Hex: {},
    Base64: {
      parse: value => Buffer.from(value, 'base64'),
      stringify: value => Buffer.from(value).toString('base64')
    }
  },
  MD5: value => ({ toString: () => crypto.createHash('md5').update(String(value)).digest('hex') }),
  HmacMD5: (value, key) => ({ toString: () => crypto.createHmac('md5', Buffer.from(key)).update(String(value)).digest('base64') })
};
function response(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => headers[name.toLowerCase()] || null },
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}
global.fetch = async url => {
  if (url.includes('api.themoviedb.org/3/movie/')) return response(200, { title: 'Demo Indian Film', release_date: '2024-01-01' });
  if (url.includes('apig.inmoviebox.com')) return response(200, {}, { 'x-user': JSON.stringify({ token: 'test-guest-token' }) });
  if (url.includes('/subject-api/search/v2')) return response(200, { data: { results: [{ subjects: [{
    subjectId: '12345678901', title: 'Demo Indian Film', subjectType: 1,
    countryIso: 'IN', releaseDate: '2024-01-01', hasResource: true,
    detailUrl: 'https://movie-box.co/detail/demo'
  }] }] } });
  if (url.includes('/subject-api/get?subjectId=')) return response(200, { data: {
    subjectId: '12345678901', title: 'Demo Indian Film', subjectType: 1,
    detailUrl: 'https://movie-box.co/detail/demo', dubs: []
  } });
  if (url.includes('/wefeed-h5api-bff/detail?subjectId=')) return response(200, { data: { subject: { subjectId: '12345678901', detailPath: 'demo', dubs: [] } } });
  if (url.includes('/wefeed-h5api-bff/detail?detailPath=')) return response(200, { data: { subject: { dubs: [] } } });
  if (url.includes('/wefeed-h5api-bff/subject/play')) return response(200, { data: {
    hls: [{ id: 'stream-1', url: 'https://cdn.example/video.m3u8', resolutions: '1080', format: 'HLS' }]
  } });
  if (url.includes('get-stream-captions')) return response(200, { data: {
    extCaptions: [{ url: 'https://cdn.example/sub.vtt', lanName: 'English' }]
  } });
  if (url.includes('get-ext-captions')) return response(200, { data: { extCaptions: [] } });
  return response(404, {});
};

const provider = require(path.join(__dirname, '..', 'providers', 'moviebox.js'));
provider.getStreams('123', 'movie', undefined, undefined).then(results => {
  if (results.length !== 1) throw new Error('Expected one mock stream');
  if (results[0].type !== 'm3u8') throw new Error('Expected HLS stream type');
  if (results[0].quality !== '1080p') throw new Error('Expected 1080p quality');
  if (!results[0].subtitles || results[0].subtitles[0].language !== 'English') throw new Error('Expected subtitle result');
  console.log('Provider smoke test passed.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
