const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const admin = require('firebase-admin');

// Initialize Firebase Admin
try {
  let serviceAccount = null;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
      console.log('✅ Loading Firebase Credentials from process.env.FIREBASE_SERVICE_ACCOUNT');
    } catch (e) {
      console.error('❌ Error parsing FIREBASE_SERVICE_ACCOUNT environment variable:', e.message);
    }
  } else {
    const keyPath = path.join(__dirname, 'firebase-key.json');
    if (fs.existsSync(keyPath)) {
      serviceAccount = require(keyPath);
      console.log('✅ Loading Firebase Credentials from firebase-key.json');
    }
  }

  if (serviceAccount) {
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    console.log('✅ Firebase Admin SDK Initialized Successfully');
  } else {
    console.warn('⚠️ Firebase credentials not found. FCM notifications and Firestore are disabled.');
  }
} catch (err) {
  console.error('❌ Failed to initialize Firebase Admin SDK:', err.message);
}

const app = express();
const PORT = process.env.PORT || 5000;

// Live Render URL (set this to your actual Render backend URL)
const LIVE_BASE_URL = process.env.RENDER_EXTERNAL_URL || '';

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

// Helper: Get the public base URL for uploaded files
function getPublicBaseUrl(req) {
  if (LIVE_BASE_URL && LIVE_BASE_URL.trim().length > 0) {
    return LIVE_BASE_URL.trim().replace(/\/$/, '');
  }
  const protocol = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host');
  return `${protocol}://${host}`;
}

// Helper DB Read/Write (Fallback when Firestore is inactive)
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

// --- ImgBB Image Upload Helper ---
const https = require('https');

async function uploadToImgBB(fileBuffer) {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.IMGBB_API_KEY;
    if (!apiKey) {
      return reject(new Error('IMGBB_API_KEY environment variable is not set'));
    }

    const base64Image = fileBuffer.toString('base64');
    const postData = `key=${encodeURIComponent(apiKey)}&image=${encodeURIComponent(base64Image)}`;

    const options = {
      hostname: 'api.imgbb.com',
      port: 443,
      path: '/1/upload',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.success && parsed.data && parsed.data.url) {
            resolve(parsed.data.url);
          } else {
            reject(new Error(parsed.error ? parsed.error.message : 'ImgBB upload failed'));
          }
        } catch (e) {
          reject(new Error('Failed to parse ImgBB response: ' + e.message));
        }
      });
    });

    req.on('error', (e) => {
      reject(e);
    });

    req.write(postData);
    req.end();
  });
}

// --- Firestore DB Integration ---
let isFirestoreActive = false;
let firestoreDb = null;

if (admin.apps.length > 0) {
  try {
    firestoreDb = admin.firestore();
    isFirestoreActive = true;
    console.log('🔥 Firestore Database Integration Enabled');
  } catch (err) {
    console.warn('⚠️ Firestore could not be initialized:', err.message);
  }
}

const dbAdapter = {
  // 1. Contact Config
  getContactConfig: async () => {
    if (isFirestoreActive) {
      const doc = await firestoreDb.collection('settings').doc('contact').get();
      return doc.exists ? doc.data() : {
        email: 'balukasoft@gmail.com',
        phone: '+8801700000000',
        whatsapp: 'https://wa.me/8801700000000',
        website: 'https://sites.google.com/view/myprompt-ai-image-genaret/home'
      };
    } else {
      const db = readDB();
      return db.contactConfig || {
        email: 'balukasoft@gmail.com',
        phone: '+8801700000000',
        whatsapp: 'https://wa.me/8801700000000',
        website: 'https://sites.google.com/view/myprompt-ai-image-genaret/home'
      };
    }
  },

  saveContactConfig: async (config) => {
    if (isFirestoreActive) {
      await firestoreDb.collection('settings').doc('contact').set(config);
    } else {
      const db = readDB();
      db.contactConfig = config;
      writeDB(db);
    }
  },

  // 2. Default YouTube URL
  getDefaultYoutubeUrl: async () => {
    if (isFirestoreActive) {
      const doc = await firestoreDb.collection('settings').doc('youtube').get();
      return doc.exists ? doc.data().url : 'https://www.youtube.com/watch?v=dQw4w9WgXQ';
    } else {
      const db = readDB();
      return db.defaultYoutubeUrl || 'https://www.youtube.com/watch?v=dQw4w9WgXQ';
    }
  },

  updateDefaultYoutubeUrl: async (url) => {
    if (isFirestoreActive) {
      await firestoreDb.collection('settings').doc('youtube').set({ url });
    } else {
      const db = readDB();
      db.defaultYoutubeUrl = url;
      writeDB(db);
    }
  },

  // 3. Categories
  getCategories: async () => {
    if (isFirestoreActive) {
      const snapshot = await firestoreDb.collection('categories').get();
      if (snapshot.empty) {
        const db = readDB();
        const cats = db.categories || [];
        for (const cat of cats) {
          await firestoreDb.collection('categories').doc(cat.id).set(cat);
        }
        return cats;
      }
      return snapshot.docs.map(doc => doc.data());
    } else {
      const db = readDB();
      return db.categories || [];
    }
  },

  saveCategory: async (category) => {
    if (isFirestoreActive) {
      await firestoreDb.collection('categories').doc(category.id).set(category);
    } else {
      const db = readDB();
      db.categories.push(category);
      writeDB(db);
    }
  },

  // 4. Prompts (Handles filtering by category & search query)
  getPrompts: async (categoryId, searchQuery) => {
    let prompts = [];
    if (isFirestoreActive) {
      let queryRef = firestoreDb.collection('prompts');
      
      const countSnap = await queryRef.limit(1).get();
      if (countSnap.empty) {
        const db = readDB();
        const localPrompts = db.prompts || [];
        for (const p of localPrompts) {
          await firestoreDb.collection('prompts').doc(p.id).set(p);
        }
        prompts = localPrompts;
      } else {
        const snapshot = await queryRef.get();
        prompts = snapshot.docs.map(doc => doc.data());
        prompts.sort((a, b) => b.id.localeCompare(a.id));
      }
    } else {
      const db = readDB();
      prompts = db.prompts || [];
    }

    if (categoryId) {
      prompts = prompts.filter(p => p.categoryId === categoryId);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      prompts = prompts.filter(
        p =>
          p.title.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.content.toLowerCase().includes(q) ||
          (p.tags && p.tags.some(t => t.toLowerCase().includes(q)))
      );
    }
    return prompts;
  },

  getPromptById: async (id) => {
    if (isFirestoreActive) {
      const doc = await firestoreDb.collection('prompts').doc(id).get();
      return doc.exists ? doc.data() : null;
    } else {
      const db = readDB();
      return (db.prompts || []).find(p => p.id === id) || null;
    }
  },

  savePrompt: async (prompt) => {
    if (isFirestoreActive) {
      await firestoreDb.collection('prompts').doc(prompt.id).set(prompt);
      
      const catRef = firestoreDb.collection('categories').doc(prompt.categoryId);
      const catDoc = await catRef.get();
      if (catDoc.exists) {
        const catData = catDoc.data();
        await catRef.update({ promptCount: (catData.promptCount || 0) + 1 });
      }

      const notification = {
        id: prompt.id,
        title: '🎨 New AI Photo Edit Uploaded!',
        body: `${prompt.categoryName}: Tap to view new AI photo edit prompt!`,
        categoryName: prompt.categoryName,
        imageUrl: prompt.imageUrl,
        timestamp: Date.now()
      };
      await firestoreDb.collection('settings').doc('latestNotification').set(notification);
    } else {
      const db = readDB();
      db.prompts.unshift(prompt);
      
      db.latestNotification = {
        id: prompt.id,
        title: '🎨 New AI Photo Edit Uploaded!',
        body: `${prompt.categoryName}: Tap to view new AI photo edit prompt!`,
        categoryName: prompt.categoryName,
        imageUrl: prompt.imageUrl,
        timestamp: Date.now()
      };

      const catIdx = db.categories.findIndex(c => c.id === prompt.categoryId);
      if (catIdx !== -1) {
        db.categories[catIdx].promptCount = (db.categories[catIdx].promptCount || 0) + 1;
      }
      writeDB(db);
    }
  },

  updatePrompt: async (id, updatedData) => {
    if (isFirestoreActive) {
      const docRef = firestoreDb.collection('prompts').doc(id);
      await docRef.update(updatedData);
      const updatedDoc = await docRef.get();
      return updatedDoc.data();
    } else {
      const db = readDB();
      const idx = db.prompts.findIndex(p => p.id === id);
      if (idx !== -1) {
        db.prompts[idx] = { ...db.prompts[idx], ...updatedData };
        writeDB(db);
        return db.prompts[idx];
      }
      return null;
    }
  },

  deletePrompt: async (id) => {
    if (isFirestoreActive) {
      const docRef = firestoreDb.collection('prompts').doc(id);
      const doc = await docRef.get();
      if (doc.exists) {
        const promptData = doc.data();
        await docRef.delete();

        const catRef = firestoreDb.collection('categories').doc(promptData.categoryId);
        const catDoc = await catRef.get();
        if (catDoc.exists) {
          const catData = catDoc.data();
          await catRef.update({ promptCount: Math.max(0, (catData.promptCount || 0) - 1) });
        }
        return true;
      }
      return false;
    } else {
      const db = readDB();
      const idx = db.prompts.findIndex(p => p.id === id);
      if (idx !== -1) {
        const categoryId = db.prompts[idx].categoryId;
        db.prompts.splice(idx, 1);
        
        const catIdx = db.categories.findIndex(c => c.id === categoryId);
        if (catIdx !== -1) {
          db.categories[catIdx].promptCount = Math.max(0, (db.categories[catIdx].promptCount || 0) - 1);
        }
        writeDB(db);
        return true;
      }
      return false;
    }
  },

  incrementView: async (id) => {
    if (isFirestoreActive) {
      const docRef = firestoreDb.collection('prompts').doc(id);
      const doc = await docRef.get();
      if (doc.exists) {
        await docRef.update({ viewsCount: (doc.data().viewsCount || 0) + 1 });
      }
    } else {
      const db = readDB();
      const prompt = db.prompts.find(p => p.id === id);
      if (prompt) {
        prompt.viewsCount = (prompt.viewsCount || 0) + 1;
        writeDB(db);
      }
    }
  },

  incrementCopy: async (id) => {
    if (isFirestoreActive) {
      const docRef = firestoreDb.collection('prompts').doc(id);
      const doc = await docRef.get();
      if (doc.exists) {
        await docRef.update({ copyCount: (doc.data().copyCount || 0) + 1 });
      }
    } else {
      const db = readDB();
      const prompt = db.prompts.find(p => p.id === id);
      if (prompt) {
        prompt.copyCount = (prompt.copyCount || 0) + 1;
        writeDB(db);
      }
    }
  },

  // 5. App Version
  getAppVersion: async () => {
    if (isFirestoreActive) {
      const doc = await firestoreDb.collection('settings').doc('appVersion').get();
      return doc.exists ? doc.data() : {
        version: '1.0.0',
        buildNumber: 1,
        forceUpdate: false,
        updateUrl: 'https://mypromptapp.com/download',
        releaseNotes: 'Performance improvements and bug fixes.',
      };
    } else {
      const db = readDB();
      return db.appVersion || {
        version: '1.0.0',
        buildNumber: 1,
        forceUpdate: false,
        updateUrl: 'https://mypromptapp.com/download',
        releaseNotes: 'Performance improvements and bug fixes.',
      };
    }
  }
};

// Root redirect to Admin Panel
app.get('/', (req, res) => {
  res.redirect('/admin');
});

// --- API ENDPOINTS ---

// 0. Contact Config API Endpoints
app.get('/v1/contact', async (req, res) => {
  try {
    const config = await dbAdapter.getContactConfig();
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/v1/contact', async (req, res) => {
  const { email, phone, whatsapp, website } = req.body;
  try {
    const contactConfig = {
      email: (email || '').trim() || 'balukasoft@gmail.com',
      phone: (phone || '').trim() || '',
      whatsapp: (whatsapp || '').trim() || '',
      website: (website || '').trim() || 'https://sites.google.com/view/myprompt-ai-image-genaret/home'
    };
    await dbAdapter.saveContactConfig(contactConfig);
    res.json({ success: true, contactConfig });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 1. GET /v1/categories
app.get('/v1/categories', async (req, res) => {
  try {
    const categories = await dbAdapter.getCategories();
    res.json(categories || []);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. POST /v1/categories (Add New Category from Admin)
app.post('/v1/categories', async (req, res) => {
  const { name, colorHex, iconName } = req.body;
  if (!name || name.trim().length === 0) {
    return res.status(400).json({ error: 'Category name is required' });
  }

  try {
    const trimmedName = name.trim();
    const categories = await dbAdapter.getCategories();

    // Check if category already exists
    const existing = categories.find(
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

    await dbAdapter.saveCategory(newCat);
    res.json({ success: true, category: newCat });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. GET /v1/prompts (Supports ?category=cat_id & ?q=search)
app.get('/v1/prompts', async (req, res) => {
  try {
    const { category, q } = req.query;
    const prompts = await dbAdapter.getPrompts(category, q);
    res.json(prompts);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /v1/prompts/:id
app.get('/v1/prompts/:id', async (req, res) => {
  try {
    const prompt = await dbAdapter.getPromptById(req.params.id);
    if (prompt) res.json(prompt);
    else res.status(404).json({ error: 'Prompt not found' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. POST /v1/prompts (Upload New Photo & Prompt - YouTube Link auto-fallback)
app.post('/v1/prompts', upload.single('imageFile'), async (req, res) => {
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
      if (req.file) {
        fs.unlink(req.file.path, () => {});
      }
      return res.status(400).json({ error: 'AI Prompt Content is required' });
    }

    const id = 'p_' + Date.now();
    const defaultYoutubeUrl = await dbAdapter.getDefaultYoutubeUrl();

    // Determine final YouTube link
    let finalYoutubeUrl = (youtubeUrl && youtubeUrl.trim().length > 0)
      ? youtubeUrl.trim()
      : defaultYoutubeUrl;

    if (youtubeUrl && youtubeUrl.trim().length > 0) {
      await dbAdapter.updateDefaultYoutubeUrl(youtubeUrl.trim());
    }

    const finalTitle = (title && title.trim().length > 0)
      ? title.trim()
      : (categoryName ? `${categoryName} AI Photo Edit` : 'AI Photo Edit');

    let finalImageUrl = imageUrl || '';
    if (req.file) {
      if (process.env.IMGBB_API_KEY) {
        try {
          console.log('📤 Uploading image to ImgBB...');
          const fileBuffer = fs.readFileSync(req.file.path);
          finalImageUrl = await uploadToImgBB(fileBuffer);
          console.log('✅ Image uploaded to ImgBB:', finalImageUrl);
          fs.unlink(req.file.path, () => {});
        } catch (uploadErr) {
          console.error('❌ ImgBB upload failed, falling back to local file:', uploadErr.message);
          const baseUrl = getPublicBaseUrl(req);
          finalImageUrl = `${baseUrl}/uploads/${req.file.filename}`;
        }
      } else {
        const baseUrl = getPublicBaseUrl(req);
        finalImageUrl = `${baseUrl}/uploads/${req.file.filename}`;
      }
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

    await dbAdapter.savePrompt(newPrompt);

    // Send FCM notification
    if (admin.apps.length > 0) {
      const message = {
        notification: {
          title: '🎨 New AI Photo Edit Uploaded!',
          body: `${newPrompt.categoryName}: Tap to view new AI photo edit prompt!`,
        },
        data: {
          promptId: newPrompt.id,
          categoryName: newPrompt.categoryName,
          imageUrl: newPrompt.imageUrl,
        },
        topic: 'new_prompts',
      };

      admin.messaging().send(message)
        .then((response) => {
          console.log('✅ Successfully sent FCM message:', response);
        })
        .catch((error) => {
          console.error('❌ Error sending FCM message:', error);
        });
    }

    const freshYtUrl = await dbAdapter.getDefaultYoutubeUrl();
    res.json({ success: true, prompt: newPrompt, defaultYoutubeUrl: freshYtUrl });
  } catch (err) {
    if (req.file) {
      fs.unlink(req.file.path, () => {});
    }
    res.status(500).json({ error: 'Failed to save prompt: ' + err.message });
  }
});

// 5. PUT /v1/prompts/:id (Edit Existing Photo & Prompt)
app.put('/v1/prompts/:id', upload.single('imageFile'), async (req, res) => {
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

    const existing = await dbAdapter.getPromptById(id);
    if (!existing) {
      if (req.file) {
        fs.unlink(req.file.path, () => {});
      }
      return res.status(404).json({ error: 'Prompt not found' });
    }

    let finalImageUrl = existing.imageUrl;
    if (req.file) {
      if (process.env.IMGBB_API_KEY) {
        try {
          console.log('📤 Uploading image to ImgBB...');
          const fileBuffer = fs.readFileSync(req.file.path);
          finalImageUrl = await uploadToImgBB(fileBuffer);
          console.log('✅ Image uploaded to ImgBB:', finalImageUrl);
          fs.unlink(req.file.path, () => {});
        } catch (uploadErr) {
          console.error('❌ ImgBB upload failed, falling back to local file:', uploadErr.message);
          const baseUrl = getPublicBaseUrl(req);
          finalImageUrl = `${baseUrl}/uploads/${req.file.filename}`;
        }
      } else {
        const baseUrl = getPublicBaseUrl(req);
        finalImageUrl = `${baseUrl}/uploads/${req.file.filename}`;
      }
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
      await dbAdapter.updateDefaultYoutubeUrl(youtubeUrl.trim());
    }

    const updatedFields = {
      title: finalTitle,
      description: description !== undefined ? description.trim() : existing.description,
      content: content ? content.trim() : existing.content,
      categoryId: categoryId || existing.categoryId,
      categoryName: categoryName || existing.categoryName,
      imageUrl: finalImageUrl,
      youtubeUrl: finalYoutubeUrl,
      tags: processedTags,
    };

    const updatedPrompt = await dbAdapter.updatePrompt(id, updatedFields);
    const freshYtUrl = await dbAdapter.getDefaultYoutubeUrl();
    res.json({ success: true, prompt: updatedPrompt, defaultYoutubeUrl: freshYtUrl });
  } catch (err) {
    if (req.file) {
      fs.unlink(req.file.path, () => {});
    }
    res.status(500).json({ error: 'Failed to update prompt: ' + err.message });
  }
});

// 6. DELETE /v1/prompts/:id (Delete Prompt)
app.delete('/v1/prompts/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const success = await dbAdapter.deletePrompt(id);
    if (success) {
      res.json({ success: true, message: 'Prompt deleted' });
    } else {
      res.status(404).json({ error: 'Prompt not found' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. POST /v1/prompts/:id/view
app.post('/v1/prompts/:id/view', async (req, res) => {
  const { id } = req.params;
  try {
    await dbAdapter.incrementView(id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. POST /v1/prompts/:id/copy
app.post('/v1/prompts/:id/copy', async (req, res) => {
  const { id } = req.params;
  try {
    await dbAdapter.incrementCopy(id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9. GET /v1/app/version
app.get('/v1/app/version', async (req, res) => {
  try {
    const version = await dbAdapter.getAppVersion();
    res.json(version);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start Server
app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 MY PROMPT AI IMAGE BACKEND RUNNING ON PORT ${PORT}`);
  console.log(`📱 API Endpoint: http://localhost:${PORT}/v1/prompts`);
  console.log(`💻 Web Admin Panel: http://localhost:${PORT}/admin`);
  console.log(`====================================================`);
});

