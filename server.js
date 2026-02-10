const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;

const NEWS_FEEDS = [
  { name: '연합뉴스', url: 'https://www.yna.co.kr/rss/news.xml' },
  { name: 'KBS', url: 'https://news.kbs.co.kr/rss/rss.xml' },
  { name: 'MBC', url: 'https://imnews.imbc.com/rss/news/news_00.xml' },
  { name: 'JTBC', url: 'https://news-ex.jtbc.co.kr/v1/get/rss/realtime.xml' },
  { name: '조선일보', url: 'https://www.chosun.com/arc/outboundfeeds/rss/?outputType=xml' }
];


const FALLBACK_HEADLINES = [
  { source: '샘플', title: '정부 AI 산업 지원 확대 발표, 반도체·클라우드 투자 강화', link: '#', pubDate: null },
  { source: '샘플', title: '금리 동결 전망 속 물가 안정 여부에 시장 촉각', link: '#', pubDate: null },
  { source: '샘플', title: '대형 플랫폼 개인정보 보호 대책 강화 요구 확산', link: '#', pubDate: null },
  { source: '샘플', title: '수도권 교통망 확충 계획 공개, 출퇴근 시간 단축 기대', link: '#', pubDate: null },
  { source: '샘플', title: '전기차 배터리 기술 경쟁 심화, 안전성 기준 개편 논의', link: '#', pubDate: null }
];

const STOPWORDS = new Set([
  '오늘', '속보', '단독', '관련', '대한', '위한', '정도', '이후', '현재', '정부', '한국', '대한민국', '뉴스',
  '기자', '사진', '영상', '입장', '발표', '논란', '전망', '현장', '결과', '부터', '까지', '에서', '으로',
  '이다', '있다', '했다', '한다', '되는', '이번', '가장', '많은', '위해', '통해'
]);

function decodeXml(text = '') {
  return text
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function extractTag(itemXml, tagName) {
  const match = itemXml.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i'));
  return match ? decodeXml(match[1].trim()) : '';
}

function parseRssItems(xml, source) {
  const itemMatches = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  return itemMatches.slice(0, 15).map((match) => {
    const itemXml = match[1];
    return {
      source,
      title: extractTag(itemXml, 'title'),
      link: extractTag(itemXml, 'link'),
      pubDate: extractTag(itemXml, 'pubDate') || null
    };
  });
}

function extractTokens(title) {
  const cleaned = title
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .toLowerCase();

  return cleaned
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word));
}

async function fetchFeed(feed) {
  const response = await fetch(feed.url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (NewsDashboardBot)' }
  });

  if (!response.ok) {
    throw new Error(`${feed.name} RSS 요청 실패 (${response.status})`);
  }

  const xml = await response.text();
  return parseRssItems(xml, feed.name);
}

async function collectTopNews() {
  const settled = await Promise.allSettled(NEWS_FEEDS.map(fetchFeed));

  const fetchErrors = settled
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason?.message || '알 수 없는 오류');

  let articles = settled
    .filter((result) => result.status === 'fulfilled')
    .flatMap((result) => result.value)
    .filter((article) => article.title && article.link);

  let usedFallback = false;
  if (!articles.length) {
    articles = FALLBACK_HEADLINES;
    usedFallback = true;
  }

  const keywordScores = new Map();

  for (const article of articles) {
    const seenInTitle = new Set();
    for (const token of extractTokens(article.title)) {
      if (seenInTitle.has(token)) continue;
      seenInTitle.add(token);
      keywordScores.set(token, (keywordScores.get(token) || 0) + 1);
    }
  }

  const topKeywords = [...keywordScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([keyword, count]) => ({ keyword, count }));

  const topArticle = articles
    .map((article) => {
      const score = extractTokens(article.title).reduce(
        (sum, token) => sum + (keywordScores.get(token) || 0),
        0
      );
      return { ...article, score };
    })
    .sort((a, b) => b.score - a.score)[0];

  return {
    generatedAt: new Date().toISOString(),
    articleCount: articles.length,
    topKeywords,
    topArticle,
    sampleArticles: articles.slice(0, 20),
    usedFallback,
    fetchErrors
  };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(__dirname, 'public', path.normalize(requestedPath));

  if (!filePath.startsWith(path.join(__dirname, 'public'))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);

  if (requestUrl.pathname === '/api/top-news') {
    try {
      const payload = await collectTopNews();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    } catch (error) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: error.message }));
    }
    return;
  }

  serveStatic(req, res, requestUrl.pathname);
});

server.listen(PORT, () => {
  console.log(`News dashboard listening on http://localhost:${PORT}`);
});
