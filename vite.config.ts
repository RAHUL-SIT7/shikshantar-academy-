import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function copyPublicAssetsSafely(): Plugin {
  return {
    name: 'copy-public-assets-safely',
    apply: 'build',
    closeBundle() {
      const publicDir = path.resolve(process.cwd(), 'public');
      const outDir = path.resolve(process.cwd(), 'dist');
      if (!fs.existsSync(publicDir)) return;
      fs.mkdirSync(outDir, { recursive: true });
      fs.cpSync(publicDir, outDir, {
        recursive: true,
        force: true,
        filter: (src) => {
          const rel = path.relative(publicDir, src).replace(/\\/g, '/');
          if (!rel) return true;
          const lower = rel.toLowerCase();
          if (lower.endsWith('.mov') || lower.endsWith('.zip') || lower.endsWith('.patch')) {
            return false;
          }
          if (lower.startsWith('assets/aistudio/screenshot_') || lower.startsWith('assets/aistudio/screen_recording_') || lower.startsWith('assets/aistudio/inspect_')) {
            return false;
          }
          return true;
        },
      });
    },
  };
}

interface StaticSeoPage {
  slug: string;
  name: string;
  title: string;
  description: string;
  h1: string;
  lead: string;
  highlights: string[];
  extraJsonLd?: Record<string, unknown>;
}

const SITE_URL = 'https://www.shikshantaracademy.edu.np';

const PUBLIC_SEO_PAGES: StaticSeoPage[] = [
  {
    slug: 'about',
    name: 'About Us',
    title: 'About Us | Shikshantar Academy - Bastipur, Karjanha, Siraha',
    description:
      'Learn about Shikshantar Academy in Bastipur, Karjanha-05, Siraha. Founded and directed by Principal Pappu Kumar Jha, offering quality schooling from Playgroup to Class 10.',
    h1: 'About Shikshantar Academy — Bastipur, Karjanha, Siraha',
    lead: 'Shikshantar Academy is a leading English-medium school located in Bastipur, Karjanha Municipality-05, Siraha, Madhesh Province, Nepal, guided by Founder Principal Pappu Kumar Jha.',
    highlights: [
      'Comprehensive English-medium curriculum from Playgroup (PG) through Class 10 (SEE).',
      'Focus on academic excellence, discipline, moral values, and holistic student development.',
      'Dedicated faculty, modern classrooms, and parent-friendly digital ERP portal for transparent tracking.',
    ],
  },
  {
    slug: 'facilities',
    name: 'Facilities',
    title: 'School Facilities & Campus | Shikshantar Academy, Karjanha, Bastipur',
    description:
      'Explore campus facilities at Shikshantar Academy in Bastipur, Karjanha, Siraha: computer lab, science laboratory, library, playground, and student bus transport.',
    h1: 'Campus & Learning Facilities at Shikshantar Academy',
    lead: 'Our campus in Bastipur, Karjanha-05, Siraha provides safe, modern infrastructure designed to support practical learning and student well-being.',
    highlights: [
      'Dedicated Computer Laboratory and Science Laboratory for hands-on practical classes.',
      'Well-stocked School Library, spacious sports playground, and extracurricular activity spaces.',
      'Safe school bus transportation covering Bastipur, Karjanha, and surrounding areas of Siraha.',
    ],
  },
  {
    slug: 'gallery',
    name: 'Photo Gallery',
    title: 'Photo Gallery | Shikshantar Academy - Bastipur, Siraha',
    description:
      'Browse photos of campus life, annual functions, sports events, science exhibitions, and classroom activities at Shikshantar Academy Bastipur, Siraha.',
    h1: 'Campus Photo Gallery — Shikshantar Academy, Siraha',
    lead: 'Explore memorable moments from classrooms, annual cultural functions, sports days, prize distributions, and academic exhibitions at Shikshantar Academy.',
    highlights: [
      'Annual Day celebrations, cultural performances, and student award ceremonies.',
      'Science exhibitions, quiz competitions, and inter-house sports tournaments.',
      'Interactive classroom sessions and educational field trips.',
    ],
  },
  {
    slug: 'calendar',
    name: 'Academic Calendar',
    title: 'Academic Calendar | Shikshantar Academy - Bastipur, Siraha',
    description:
      'Official B.S. academic calendar for Shikshantar Academy in Bastipur, Karjanha, Siraha, showing term exams, festivals, and public holidays.',
    h1: 'Official Academic Calendar (B.S.) — Shikshantar Academy',
    lead: 'Stay updated with term examinations, school working days, national festivals, vacation schedules, and parent-teacher meeting dates at Shikshantar Academy.',
    highlights: [
      'Complete Bikram Sambat (B.S.) yearly academic calendar from Baisakh to Chaitra.',
      'First Terminal, Second Terminal, Third Terminal, and Final Examination schedules.',
      'Downloadable and printable calendar schedule for students and guardians.',
    ],
  },
  {
    slug: 'events',
    name: 'Events & Activities',
    title: 'Events & Activities | Shikshantar Academy - Bastipur, Siraha',
    description:
      'Extracurricular events, sports competitions, science exhibitions, and cultural functions at Shikshantar Academy in Bastipur, Siraha.',
    h1: 'School Events & Extracurricular Activities — Shikshantar Academy',
    lead: 'Discover upcoming and past school programs, sports meets, cultural festivals, debates, and student competitions hosted at Shikshantar Academy, Siraha.',
    highlights: [
      'Inter-house sports competitions, athletics, and physical education activities.',
      'Oratory, quiz, drawing, handwriting, and science model exhibitions.',
      'National day celebrations and community awareness programs.',
    ],
  },
  {
    slug: 'admission',
    name: 'Admission',
    title: 'Admission | Shikshantar Academy, Bastipur, Karjanha, Siraha',
    description:
      'Online admissions open at Shikshantar Academy, premier school in Bastipur, Karjanha, Siraha. Apply online for Playgroup to Class 10 with ease.',
    h1: 'Admissions Open — Shikshantar Academy, Bastipur, Siraha',
    lead: 'Apply online for admission to Shikshantar Academy from Playgroup (PG), Nursery, LKG, UKG, and Class 1 to Class 10 in Bastipur, Karjanha-05, Siraha.',
    highlights: [
      'Simple online admission application form with instant submission confirmation.',
      'Transparent admission requirements: birth certificate, previous marksheet/transfer certificate, and passport photos.',
      'For admission assistance call +977 9709867048 or +977 9807790805.',
    ],
  },
  {
    slug: 'fee-structure',
    name: 'Fee Structure',
    title: 'Fee Structure & Scholarships | Shikshantar Academy Bastipur, Siraha',
    description:
      'Transparent class-wise monthly fees, merit scholarships, and school bus transportation fare chart at Shikshantar Academy in Bastipur, Karjanha, Siraha.',
    h1: 'Transparent Fee Structure & Scholarships — Shikshantar Academy',
    lead: 'View official class-wise tuition fees, examination fees, transportation fares, and merit/need-based scholarship policies at Shikshantar Academy.',
    highlights: [
      'Clear class-wise monthly tuition structure from Playgroup to Class 10.',
      'Merit-based scholarships and sibling concessions for deserving students.',
      'Digital fee ledger and official receipt verification through the parent portal.',
    ],
  },
  {
    slug: 'notices',
    name: 'Notice Board',
    title: 'Notice Board & Circulars | Shikshantar Academy Bastipur, Siraha',
    description:
      'Latest official notices, examination schedules, circulars, and announcements from Shikshantar Academy in Bastipur, Karjanha, Siraha.',
    h1: 'Official Notice Board & Circulars — Shikshantar Academy',
    lead: 'Read the latest official announcements, exam routines, holiday notices, admission updates, and important circulars from Shikshantar Academy administration.',
    highlights: [
      'Real-time publication of terminal exam schedules and result announcements.',
      'Official holiday notices, uniform guidelines, and parent-teacher meeting circulars.',
      'Direct updates from Principal Pappu Kumar Jha and the school administration.',
    ],
  },
  {
    slug: 'contact',
    name: 'Contact Us',
    title: 'Contact Shikshantar Academy | Bastipur, Karjanha, Siraha',
    description:
      'Official contact details of Shikshantar Academy in Bastipur, Karjanha-05, Siraha. Phone: +977 9709867048, +977 9807790805. Email: academyshikshantar@gmail.com.',
    h1: 'Contact Shikshantar Academy — Bastipur, Karjanha-05, Siraha',
    lead: 'Get in touch with Shikshantar Academy for admissions, academic enquiries, fee assistance, or campus visits in Bastipur, Karjanha, Siraha, Nepal.',
    highlights: [
      'Campus Address: Bastipur, Karjanha Municipality Ward No. 05, Siraha, Madhesh Province, Nepal (56500).',
      'Official Phone Numbers: +977 9709867048, +977 9807790805.',
      'Official Email: academyshikshantar@gmail.com | Principal: Pappu Kumar Jha.',
    ],
    extraJsonLd: {
      '@context': 'https://schema.org',
      '@type': 'ContactPage',
      name: 'Contact Shikshantar Academy',
      url: `${SITE_URL}/contact`,
    },
  },
  {
    slug: 'faq',
    name: 'FAQ',
    title: 'FAQ & Help | Shikshantar Academy - Bastipur, Karjanha, Siraha',
    description:
      'Frequently asked questions about Shikshantar Academy in Bastipur, Karjanha, Siraha: admissions, leadership by Principal Pappu Kumar Jha, contact info, and fees.',
    h1: 'Frequently Asked Questions — Shikshantar Academy, Siraha',
    lead: 'Find clear answers to common parent and student questions regarding admissions, curriculum, school timings, bus routes, results, and portal login.',
    highlights: [
      'Where is Shikshantar Academy located? Bastipur, Karjanha-05, Siraha, Madhesh Province, Nepal.',
      'Who is the Principal of Shikshantar Academy? Founder Principal & Director Pappu Kumar Jha.',
      'Which classes are offered? English-medium education from Playgroup (PG) to Class 10 (SEE).',
    ],
    extraJsonLd: {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Where is Shikshantar Academy located?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Shikshantar Academy is located in Bastipur, Karjanha Municipality Ward No. 05, Siraha, Madhesh Province, Nepal.',
          },
        },
        {
          '@type': 'Question',
          name: 'Who is the Founder Principal of Shikshantar Academy?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Shikshantar Academy is founded and directed by Principal Pappu Kumar Jha.',
          },
        },
        {
          '@type': 'Question',
          name: 'How can parents contact Shikshantar Academy for admissions?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Parents can apply online at https://www.shikshantaracademy.edu.np/admission or call +977 9709867048 / +977 9807790805.',
          },
        },
      ],
    },
  },
  {
    slug: 'alumni',
    name: 'Alumni',
    title: 'Alumni & Achievements | Shikshantar Academy Bastipur, Siraha',
    description:
      'Connect with alumni of Shikshantar Academy in Bastipur, Siraha, and explore graduate milestones, higher studies, and success stories.',
    h1: 'Alumni Network & Graduate Achievements — Shikshantar Academy',
    lead: 'Celebrating former students and SEE graduates of Shikshantar Academy, Bastipur, Siraha who are excelling in higher education and professional careers across Nepal and abroad.',
    highlights: [
      'Proud community of Shikshantar Academy SEE graduates and scholarship achievers.',
      'Alumni registration and mentorship initiatives for current students.',
      'Highlighting outstanding academic and career achievements.',
    ],
  },
];

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function generateStaticSeoPages(): Plugin {
  return {
    name: 'generate-static-seo-pages',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist');
      const baseIndexPath = path.join(outDir, 'index.html');
      if (!fs.existsSync(baseIndexPath)) return;

      const baseHtml = fs.readFileSync(baseIndexPath, 'utf-8');
      const seoDir = path.join(outDir, 'seo');
      fs.mkdirSync(seoDir, { recursive: true });

      const navLinksHtml = [
        `<a href="/">Home</a>`,
        ...PUBLIC_SEO_PAGES.map((p) => `<a href="/${p.slug}">${escapeAttr(p.name)}</a>`),
      ].join(' | ');

      for (const page of PUBLIC_SEO_PAGES) {
        const canonicalUrl = `${SITE_URL}/${page.slug}`;
        const breadcrumbLd = {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: page.name, item: canonicalUrl },
          ],
        };

        const extraScripts = [
          `<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>`,
          ...(page.extraJsonLd
            ? [`<script type="application/ld+json">${JSON.stringify(page.extraJsonLd)}</script>`]
            : []),
        ].join('\n    ');

        const fallbackNoscript = `<noscript>
      <main style="font-family:system-ui,sans-serif;max-width:960px;margin:0 auto;padding:24px;color:#0f172a">
        <header>
          <h1>${escapeAttr(page.h1)}</h1>
          <p>${escapeAttr(page.lead)}</p>
        </header>
        <nav aria-label="Primary Navigation">${navLinksHtml}</nav>
        <section>
          <h2>Key Highlights</h2>
          <ul>${page.highlights.map((h) => `<li>${escapeAttr(h)}</li>`).join('')}</ul>
        </section>
      </main>
    </noscript>`;

        let pageHtml = baseHtml
          .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeAttr(page.title)}</title>`)
          .replace(
            /<meta\s+name="title"\s+content="[^"]*"\s*\/?>/i,
            `<meta name="title" content="${escapeAttr(page.title)}" />`
          )
          .replace(
            /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
            `<meta name="description" content="${escapeAttr(page.description)}" />`
          )
          .replace(
            /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
            `<meta property="og:url" content="${escapeAttr(canonicalUrl)}" />`
          )
          .replace(
            /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
            `<meta property="og:title" content="${escapeAttr(page.title)}" />`
          )
          .replace(
            /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
            `<meta property="og:description" content="${escapeAttr(page.description)}" />`
          )
          .replace(
            /<meta\s+name="twitter:url"\s+content="[^"]*"\s*\/?>/i,
            `<meta name="twitter:url" content="${escapeAttr(canonicalUrl)}" />`
          )
          .replace(
            /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
            `<meta name="twitter:title" content="${escapeAttr(page.title)}" />`
          )
          .replace(
            /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
            `<meta name="twitter:description" content="${escapeAttr(page.description)}" />`
          )
          .replace(
            /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
            `<link rel="canonical" href="${escapeAttr(canonicalUrl)}" />`
          )
          .replace(/<\/head>/i, `    ${extraScripts}\n  </head>`)
          .replace(/<noscript>[\s\S]*?<\/noscript>/i, fallbackNoscript);

        fs.writeFileSync(path.join(seoDir, `${page.slug}.html`), pageHtml, 'utf-8');
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), copyPublicAssetsSafely(), generateStaticSeoPages()],
  build: {
    copyPublicDir: false,
    chunkSizeWarningLimit: 7000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('react-dom') || id.includes('react-router-dom') || /[\\/]react[\\/]/.test(id)) {
            return 'vendor-react';
          }
          if (id.includes('firebase')) {
            return 'vendor-firebase';
          }
          if (id.includes('framer-motion') || id.includes('/motion/')) {
            return 'vendor-motion';
          }
          if (id.includes('jspdf') || id.includes('html2canvas')) {
            return 'vendor-pdf';
          }
          if (id.includes('xlsx')) {
            return 'vendor-excel';
          }
          if (id.includes('recharts')) {
            return 'vendor-charts';
          }
          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    entries: ['index.html'],
    exclude: ['lucide-react'],
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    allowedHosts: true,
    hmr: false,
    ws: false,
    watch: {
      ignored: [
        '**/.browsers/**',
        '**/jdk-21/**',
        '**/_GOLDEN_*/**',
        '**/_checkpoint_*/**',
        '**/_backup_*/**',
        '**/_phase2_*/**',
        '**/result_workspace/**',
        '**/tests/**',
        '**/live_index.*',
      ],
    },
  },
});
