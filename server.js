const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 5000;

// Path Setup
const dataDir = path.join(__dirname, 'data');
const dbPath = path.join(dataDir, 'db.json');
const uploadsDir = path.join(__dirname, 'public', 'uploads');

if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

// Multer Storage Configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname) || '.png';
    cb(null, 'photo-' + uniqueSuffix + ext);
  },
});

const upload = multer({ storage });

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(uploadsDir));
app.use('/admin', express.static(path.join(__dirname, 'public', 'admin')));

// Helper DB Read/Write
function readDB() {
  try {
    const raw = fs.readFileSync(dbPath, 'utf8');
    const data = JSON.parse(raw);
    if (!data.defaultYoutubeUrl) {
      data.defaultYoutubeUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXQ';
    }
    return data;
  } catch (err) {
    return { categories: [], prompts: [], appVersion: {}, defaultYoutubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXQ' };
  }
}

function writeDB(data) {
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), 'utf8');
}

// Root redirect to Admin Panel
app.get('/', (req, res) => {
  res.redirect('/admin');
});

// --- API ENDPOINTS ---

// 0. Contact Config API Endpoints
app.get('/v1/contact', (req, res) => {
  const db = readDB();
  res.json(db.contactConfig || {
    email: 'balukasoft@gmail.com',
    phone: '+8801700000000',
    whatsapp: 'https://wa.me/8801700000000',
    website: 'https://sites.google.com/view/myprompt-ai-image-genaret/home'
  });
});

app.put('/v1/contact', (req, res) => {
  const { email, phone, whatsapp, website } = req.body;
  const db = readDB();

  db.contactConfig = {
    email: (email || '').trim() || 'balukasoft@gmail.com',
    phone: (phone || '').trim() || '',
    whatsapp: (whatsapp || '').trim() || '',
    website: (website || '').trim() || 'https://sites.google.com/view/myprompt-ai-image-genaret/home'
  };

  writeDB(db);
  res.json({ success: true, contactConfig: db.contactConfig });
});

// 1. GET /v1/categories
app.get('/v1/categories', (req, res) => {
  const db = readDB();
  res.json(db.categories || []);
});

// 2. POST /v1/categories (Add New Category from Admin)
app.post('/v1/categories', (req, res) => {
  const { name, colorHex, iconName } = req.body;
  if (!name || name.trim().length === 0) {
    return res.status(400).json({ error: 'Category name is required' });
  }

  const db = readDB();
  const trimmedName = name.trim();

  // Check if category already exists
  const existing = db.categories.find(
    (c) => c.name.toLowerCase() === trimmedName.toLowerCase()
  );
  if (existing) {
    return res.json({ success: true, category: existing });
  }

  const id = 'cat_' + Date.now();
  const newCat = {
    id,
    name: trimmedName,
    iconName: iconName || 'image',
    colorHex: colorHex || '#3B82F6',
    promptCount: 0,
  };

  db.categories.push(newCat);
  writeDB(db);
  res.json({ success: true, category: newCat });
});

// 3. GET /v1/prompts (Supports ?category=cat_id & ?q=search)
app.get('/v1/prompts', (req, res) => {
  const db = readDB();
  let prompts = db.prompts || [];

  const { category, q } = req.query;

  if (category) {
    prompts = prompts.filter((p) => p.categoryId === category);
  }

  if (q) {
    const query = q.toLowerCase();
    prompts = prompts.filter(
      (p) =>
        p.title.toLowerCase().includes(query) ||
        p.description.toLowerCase().includes(query) ||
        p.content.toLowerCase().includes(query) ||
        (p.tags && p.tags.some((t) => t.toLowerCase().includes(query)))
    );
  }

  res.json(prompts);
});

// GET /v1/prompts/:id
app.get('/v1/prompts/:id', (req, res) => {
  const db = readDB();
  const prompt = (db.prompts || []).find((p) => p.id === req.params.id);
  if (prompt) res.json(prompt);
  else res.status(404).json({ error: 'Prompt not found' });
});

// 4. POST /v1/prompts (Upload New Photo & Prompt - YouTube Link auto-fallback)
app.post('/v1/prompts', upload.single('imageFile'), (req, res) => {
  try {
    const {
      title,
      description,
      content,
      categoryId,
      categoryName,
      imageUrl,
      youtubeUrl,
      tags,
      variables,
    } = req.body;

    if (!content || content.trim().length === 0) {
      return res.status(400).json({ error: 'AI Prompt Content is required' });
    }

    const db = readDB();
    const id = 'p_' + Date.now();

    // Determine final YouTube link (if empty, auto-use defaultYoutubeUrl)
    let finalYoutubeUrl = (youtubeUrl && youtubeUrl.trim().length > 0)
      ? youtubeUrl.trim()
      : (db.defaultYoutubeUrl || 'https://www.youtube.com/watch?v=dQw4w9WgXQ');

    if (youtubeUrl && youtubeUrl.trim().length > 0) {
      db.defaultYoutubeUrl = youtubeUrl.trim();
    }

    // Default title if title is empty
    const finalTitle = (title && title.trim().length > 0)
      ? title.trim()
      : (categoryName ? `${categoryName} AI Photo Edit` : 'AI Photo Edit');

    let finalImageUrl = imageUrl || '';
    if (req.file) {
      const host = req.get('host');
      finalImageUrl = `http://${host}/uploads/${req.file.filename}`;
    }

    if (!finalImageUrl) {
      finalImageUrl = 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800';
    }

    let processedTags = [];
    if (Array.isArray(tags)) processedTags = tags;
    else if (typeof tags === 'string' && tags.trim().length > 0) {
      processedTags = tags.split(',').map((t) => t.trim()).filter(Boolean);
    }

    let processedVariables = [];
    if (Array.isArray(variables)) processedVariables = variables;
    else if (typeof variables === 'string' && variables.trim().length > 0) {
      processedVariables = variables.split(',').map((v) => v.trim()).filter(Boolean);
    }

    const newPrompt = {
      id,
      title: finalTitle,
      description: (description || '').trim(),
      content: content.trim(),
      categoryId: categoryId || 'cat_trending',
      categoryName: categoryName || 'Trending',
      imageUrl: finalImageUrl,
      youtubeUrl: finalYoutubeUrl,
      viewsCount: 0,
      copyCount: 0,
      isFeatured: req.body.isFeatured === 'true' || req.body.isFeatured === true,
      isTrending: true,
      tags: processedTags,
      variables: processedVariables,
      createdAt: new Date().toISOString().split('T')[0],
    };

    db.prompts.unshift(newPrompt);

    db.latestNotification = {
      id: newPrompt.id,
      title: '🎨 New AI Photo Edit Uploaded!',
      body: `${newPrompt.categoryName}: Tap to view new AI photo edit prompt!`,
      categoryName: newPrompt.categoryName,
      imageUrl: newPrompt.imageUrl,
      timestamp: Date.now()
    };

    const catIdx = db.categories.findIndex((c) => c.id === newPrompt.categoryId);
    if (catIdx !== -1) {
      db.categories[catIdx].promptCount = (db.categories[catIdx].promptCount || 0) + 1;
    }

    writeDB(db);
    res.json({ success: true, prompt: newPrompt, defaultYoutubeUrl: db.defaultYoutubeUrl });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save prompt: ' + err.message });
  }
});

// 5. PUT /v1/prompts/:id (Edit Existing Photo & Prompt)
app.put('/v1/prompts/:id', upload.single('imageFile'), (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      description,
      content,
      categoryId,
      categoryName,
      imageUrl,
      youtubeUrl,
      tags,
    } = req.body;

    const db = readDB();
    const promptIdx = db.prompts.findIndex((p) => p.id === id);

    if (promptIdx === -1) {
      return res.status(404).json({ error: 'Prompt not found' });
    }

    const existing = db.prompts[promptIdx];

    let finalImageUrl = existing.imageUrl;
    if (req.file) {
      const host = req.get('host');
      finalImageUrl = `http://${host}/uploads/${req.file.filename}`;
    } else if (imageUrl && imageUrl.trim().length > 0) {
      finalImageUrl = imageUrl.trim();
    }

    let processedTags = existing.tags;
    if (Array.isArray(tags)) processedTags = tags;
    else if (typeof tags === 'string') {
      processedTags = tags.split(',').map((t) => t.trim()).filter(Boolean);
    }

    const finalTitle = (title && title.trim().length > 0)
      ? title.trim()
      : existing.title;

    let finalYoutubeUrl = (youtubeUrl !== undefined && youtubeUrl.trim().length > 0)
      ? youtubeUrl.trim()
      : existing.youtubeUrl;

    if (youtubeUrl && youtubeUrl.trim().length > 0) {
      db.defaultYoutubeUrl = youtubeUrl.trim();
    }

    db.prompts[promptIdx] = {
      ...existing,
      title: finalTitle,
      description: description !== undefined ? description.trim() : existing.description,
      content: content ? content.trim() : existing.content,
      categoryId: categoryId || existing.categoryId,
      categoryName: categoryName || existing.categoryName,
      imageUrl: finalImageUrl,
      youtubeUrl: finalYoutubeUrl,
      tags: processedTags,
    };

    writeDB(db);
    res.json({ success: true, prompt: db.prompts[promptIdx], defaultYoutubeUrl: db.defaultYoutubeUrl });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update prompt: ' + err.message });
  }
});

// 6. DELETE /v1/prompts/:id (Delete Prompt)
app.delete('/v1/prompts/:id', (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const idx = db.prompts.findIndex((p) => p.id === id);
  if (idx !== -1) {
    db.prompts.splice(idx, 1);
    writeDB(db);
    res.json({ success: true, message: 'Prompt deleted' });
  } else {
    res.status(404).json({ error: 'Prompt not found' });
  }
});

// 7. POST /v1/prompts/:id/view
app.post('/v1/prompts/:id/view', (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const prompt = db.prompts.find((p) => p.id === id);
  if (prompt) {
    prompt.viewsCount = (prompt.viewsCount || 0) + 1;
    writeDB(db);
  }
  res.json({ success: true });
});

// 8. POST /v1/prompts/:id/copy
app.post('/v1/prompts/:id/copy', (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const prompt = db.prompts.find((p) => p.id === id);
  if (prompt) {
    prompt.copyCount = (prompt.copyCount || 0) + 1;
    writeDB(db);
  }
  res.json({ success: true });
});

// 9. GET /v1/app/version
app.get('/v1/app/version', (req, res) => {
  const db = readDB();
  res.json(
    db.appVersion || {
      version: '1.0.0',
      buildNumber: 1,
      forceUpdate: false,
      updateUrl: 'https://mypromptapp.com/download',
      releaseNotes: 'Performance improvements and bug fixes.',
    }
  );
});

// Start Server
app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 MY PROMPT AI IMAGE BACKEND RUNNING ON PORT ${PORT}`);
  console.log(`📱 API Endpoint: http://localhost:${PORT}/v1/prompts`);
  console.log(`💻 Web Admin Panel: http://localhost:${PORT}/admin`);
  console.log(`====================================================`);
});
