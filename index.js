const express = require('express');
const sharp = require('sharp');

const app = express();
const PORT = process.env.PORT || 3000;

const MAX_SVG_BYTES = 10 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const FETCH_TIMEOUT_MS = 15_000;

class PayloadTooLargeError extends Error {}

function parseDimension(value, name) {
  if (value === undefined) return null;

  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    throw new Error(`${name} must be a positive whole number`);
  }

  const dimension = Number(value);
  if (!Number.isSafeInteger(dimension) || dimension > MAX_DIMENSION) {
    throw new Error(`${name} must be no greater than ${MAX_DIMENSION}`);
  }

  return dimension;
}

function decodeQueryPart(value) {
  return decodeURIComponent(value.replace(/\+/g, ' '));
}

function getQueryKey(pair) {
  const equalsIndex = pair.indexOf('=');
  const rawKey = equalsIndex === -1 ? pair : pair.slice(0, equalsIndex);
  return decodeQueryPart(rawKey);
}

function getOuterQueryValue(pairs, name) {
  const values = [];

  for (const pair of pairs) {
    const equalsIndex = pair.indexOf('=');
    const rawKey = equalsIndex === -1 ? pair : pair.slice(0, equalsIndex);
    if (decodeQueryPart(rawKey) !== name) continue;

    const rawValue = equalsIndex === -1 ? '' : pair.slice(equalsIndex + 1);
    values.push(decodeQueryPart(rawValue));
  }

  if (values.length > 1) {
    throw new Error(`${name} must appear only once`);
  }

  return values[0];
}

async function readResponseLimited(response, maxBytes) {
  if (!response.body) {
    throw new Error('The SVG response had no body');
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new PayloadTooLargeError();
    }

    chunks.push(Buffer.from(value));
  }

  return Buffer.concat(chunks, totalBytes);
}

app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

app.get('/convert', async (req, res) => {
  const queryStart = req.originalUrl.indexOf('?');
  const rawQuery = queryStart === -1 ? '' : req.originalUrl.slice(queryStart + 1);
  const queryPairs = rawQuery.split('&');
  let urlPairIndex;

  try {
    urlPairIndex = queryPairs.findIndex((pair) => getQueryKey(pair) === 'url');
  } catch (error) {
    return res.status(400).json({ error: 'Malformed query string' });
  }

  if (urlPairIndex === -1) {
    return res.status(400).json({ error: 'Missing or invalid ?url= parameter' });
  }

  const outerQueryPairs = queryPairs.slice(0, urlPairIndex);
  const urlPair = queryPairs[urlPairIndex];
  const urlValueStart = urlPair.indexOf('=');
  if (urlValueStart === -1) {
    return res.status(400).json({ error: 'Missing or invalid ?url= parameter' });
  }

  const url = [
    urlPair.slice(urlValueStart + 1),
    ...queryPairs.slice(urlPairIndex + 1),
  ].join('&');

  if (!url.trim()) {
    return res.status(400).json({ error: 'Missing or invalid ?url= parameter' });
  }

  let sourceUrl;
  let width;
  let height;

  try {
    sourceUrl = new URL(url);
    if (sourceUrl.protocol !== 'http:' && sourceUrl.protocol !== 'https:') {
      return res.status(400).json({ error: 'URL must use http or https' });
    }

    width = parseDimension(getOuterQueryValue(outerQueryPairs, 'width'), 'width');
    height = parseDimension(getOuterQueryValue(outerQueryPairs, 'height'), 'height');
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  let response;
  try {
    response = await fetch(sourceUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    console.error('SVG fetch failed:', error);
    const timedOut = error.name === 'TimeoutError';
    return res.status(timedOut ? 504 : 502).json({
      error: timedOut ? 'Fetching the SVG timed out' : 'Could not fetch the SVG URL',
    });
  }

  if (!response.ok) {
    await response.body?.cancel();
    return res.status(502).json({
      error: `SVG server returned status ${response.status}`,
    });
  }

  let svgBuffer;
  try {
    svgBuffer = await readResponseLimited(response, MAX_SVG_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return res.status(413).json({ error: 'SVG is too large' });
    }

    console.error('Reading SVG response failed:', error);
    return res.status(502).json({ error: 'Could not read the SVG response' });
  }

  try {
    let transformer = sharp(svgBuffer, {
      density: 300,
      limitInputPixels: 40_000_000,
    });

    if (width || height) {
      transformer = transformer.resize(width, height, { fit: 'fill' });
    }

    const pngBuffer = await transformer.png().toBuffer();

    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    return res.send(pngBuffer);
  } catch (error) {
    console.error('SVG conversion failed:', error);
    return res.status(422).json({ error: 'Could not convert the SVG' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
