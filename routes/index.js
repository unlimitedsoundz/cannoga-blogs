const express = require('express');
const ejs = require('ejs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const router = express.Router();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('FATAL: Missing Supabase env vars. Check Hostinger env panel.');
  console.error('SUPABASE_URL present:', !!supabaseUrl);
  console.error('SUPABASE_ANON_KEY present:', !!supabaseKey);
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

// In-memory cache with request coalescing to prevent concurrent crawls from overwhelming Supabase
const CACHE_TTL_MS = 5 * 60 * 1000;
let cachedBlogs = null;
let cacheTimestamp = 0;
let inFlightFetch = null;

async function getPublishedBlogs() {
  const now = Date.now();
  if (cachedBlogs && (now - cacheTimestamp) < CACHE_TTL_MS) {
    return cachedBlogs;
  }

  if (inFlightFetch) {
    return inFlightFetch;
  }

  inFlightFetch = (async () => {
    try {
      const { data, error } = await supabase
        .from('blogs')
        .select('*')
        .eq('published', true)
        .order('publishDate', { ascending: false });

      if (error) throw error;
      cachedBlogs = data || [];
      cacheTimestamp = Date.now();
      return cachedBlogs;
    } catch (err) {
      if (cachedBlogs) {
        console.error('Supabase fetch failed, serving stale cache:', err.message || err);
        return cachedBlogs;
      }
      throw err;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

function filterBlogs(blogs, category, search) {
  let result = blogs;
  if (category) {
    const catLower = String(category).toLowerCase();
    result = result.filter(b =>
      (b.title && b.title.toLowerCase().includes(catLower)) ||
      (b.content && b.content.toLowerCase().includes(catLower)) ||
      (b.excerpt && b.excerpt.toLowerCase().includes(catLower))
    );
  }
  if (search) {
    const searchLower = String(search).toLowerCase();
    result = result.filter(b =>
      (b.title && b.title.toLowerCase().includes(searchLower)) ||
      (b.content && b.content.toLowerCase().includes(searchLower)) ||
      (b.excerpt && b.excerpt.toLowerCase().includes(searchLower))
    );
  }
  return result;
}

// Helper function to format date
function formatToDDMMYYYY(dateString) {
  const date = new Date(dateString);
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}.${month}.${year}`;
}

// API endpoint for loading more posts
router.get('/api/posts', async (req, res) => {
  try {
    const category = req.query.category;
    const search = req.query.search;
    const offset = parseInt(req.query.offset) || 0;
    const limit = parseInt(req.query.limit) || 3;

    const allBlogs = await getPublishedBlogs();
    const filtered = filterBlogs(allBlogs, category, search);
    const posts = filtered.slice(offset, offset + limit);

    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
    res.json({ posts });
  } catch (error) {
    console.error('Error fetching more posts:', error);
    res.status(500).json({ error: 'Error loading posts' });
  }
});

// Blog list page
router.get('/', async (req, res) => {
  try {
    const category = req.query.category;
    const search = req.query.search;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const postsPerPage = 6; // Show 6 initially
    const offset = (page - 1) * postsPerPage;

    const allBlogs = await getPublishedBlogs();
    const filtered = filterBlogs(allBlogs, category, search);
    const count = filtered.length;
    const posts = filtered.slice(offset, offset + postsPerPage);

    const totalPages = Math.ceil(count / postsPerPage);
    const hasMorePosts = count > postsPerPage;

    const categories = [
      'Student Life',
      'Canada',
      'University',
      'Education',
      'International Students'
    ].sort();

    // Render the blog content
    const blogContent = await ejs.renderFile(path.join(__dirname, '../views/blog/index.ejs'), {
      posts,
      currentOffset: offset,
      hasMorePosts,
      category,
      categories,
      search,
      currentPage: page,
      totalPages,
      formatToDDMMYYYY
    });

    const fullPage = await ejs.renderFile(path.join(__dirname, '../views/layouts/main.ejs'), {
      title: category ? `${category} | Cannoga College Blog` : (search ? `Search: ${search} | Cannoga College Blog` : 'Cannoga College Blog'),
      metaDescription: category ? `Read articles about ${category} from Cannoga College student ambassadors.` : 'Stories and insights from Cannoga College student ambassadors sharing their experiences studying and living in Canada.',
      ogImage: null,
      isHome: !category && !search && page === 1,
      body: blogContent
    });

    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
    res.send(fullPage);
  } catch (error) {
    console.error('Error fetching blog posts:', error);
    const errorContent = await ejs.renderFile(path.join(__dirname, '../views/error.ejs'), {
      message: 'Error loading blog posts',
      status: 500
    });

    const fullPage = await ejs.renderFile(path.join(__dirname, '../views/layouts/main.ejs'), {
      title: 'Error | Cannoga Blog',
      metaDescription: 'An error occurred while loading blog posts.',
      ogImage: null,
      body: errorContent
    });

    res.status(500).send(fullPage);
  }
});

// Individual blog post page
router.get('/:slug', async (req, res) => {
  try {
    const rawSlug = req.params.slug;
    const decodedSlug = decodeURIComponent(rawSlug);
    const sanitizedSlug = decodedSlug
      .toLowerCase()
      .trim()
      .replace(/[,._\s/]+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');

    const allBlogs = await getPublishedBlogs();
    const post = allBlogs.find(
      b => b.slug === rawSlug || b.slug === decodedSlug || b.slug === sanitizedSlug
    ) || null;

    if (!post) {
      const errorContent = await ejs.renderFile(path.join(__dirname, '../views/error.ejs'), {
        message: 'Blog post not found',
        status: 404
      });

      const fullPage = await ejs.renderFile(path.join(__dirname, '../views/layouts/main.ejs'), {
        title: 'Post Not Found | Cannoga Blog',
        metaDescription: 'The requested blog post could not be found.',
        ogImage: null,
        body: errorContent
      });

      return res.status(404).send(fullPage);
    }

    const otherBlogs = allBlogs.filter(b => b.id !== post.id).slice(0, 2);

    let prevBlog = null;
    let nextBlog = null;

    const currentIndex = allBlogs.findIndex(b => b.id === post.id);
    if (currentIndex > 0) {
      prevBlog = allBlogs[currentIndex - 1];
    }
    if (currentIndex < allBlogs.length - 1 && currentIndex !== -1) {
      nextBlog = allBlogs[currentIndex + 1];
    }

    // Render the blog content
    const blogContent = await ejs.renderFile(path.join(__dirname, '../views/blog/post.ejs'), {
      post,
      otherBlogs,
      prevBlog,
      nextBlog,
      formatToDDMMYYYY
    });

    const fullPage = await ejs.renderFile(path.join(__dirname, '../views/layouts/main.ejs'), {
      title: post.title ? `${post.title} | Cannoga College Blog` : 'Cannoga College Blog',
      metaDescription: post.excerpt || (post.content ? post.content.replace(/<[^>]*>/g, '').substring(0, 160) : 'Cannoga College Blog Post'),
      ogImage: post.imageUrl || post.og_image || null,
      isHome: false,
      body: blogContent
    });

    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
    res.send(fullPage);
  } catch (error) {
    console.error('Error fetching blog post:', error);
    const errorContent = await ejs.renderFile(path.join(__dirname, '../views/error.ejs'), {
      message: 'Error loading blog post: ' + (error?.message || 'Server error'),
      status: 500
    });

    const fullPage = await ejs.renderFile(path.join(__dirname, '../views/layouts/main.ejs'), {
      title: 'Error | Cannoga Blog',
      metaDescription: 'An error occurred while loading this blog post.',
      ogImage: null,
      body: errorContent
    });

    res.status(500).send(fullPage);
  }
});

module.exports = router;