const express = require('express');
const sharp = require('sharp');

const app = express();
const PORT = process.env.PORT || 3000;

app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

app.get('/convert', async (req, res) => {
  const { url, width, height } = req.query;

  if (!url) {
    return res.status(400).json({ error: 'Missing ?url= parameter' });
  }

  try {
    const response = await fetch(url);
    if (!response.ok) {
      return res.status(400).json({ error: `Failed to fetch SVG: ${response.statusText}` });
    }

    const svgBuffer = Buffer.from(await response.arrayBuffer());
    let transformer = sharp(svgBuffer, { density: 300 });

    if (width || height) {
      transformer = transformer.resize(
        width ? parseInt(width, 10) : null,
        height ? parseInt(height, 10) : null
      );
    }

    const pngBuffer = await transformer.png().toBuffer();

    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(pngBuffer);
  } catch (err) {
    res.status(500).json({ error: 'Conversion failed', details: err.message });
  }
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
