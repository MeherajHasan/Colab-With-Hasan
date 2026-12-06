# ColabWithHasan 🎓

**ColabWithHasan** is a modern research collaboration and academic project management portal built for Principal Investigators, lab leads, students, and co-authors. It coordinates manuscripts, sequential pipelines, shared multi-assignee tasks, file attachments, and an integrated **\$0-cost AI research companion (Lumi)** from ideation to camera-ready publication.

---

## 🌟 Key Features

### 🦉 Lumi AI — \$0 Research Companion & Agentic Workflows
Powered by **Supabase `pgvector` + Postgres Full-Text Search (Hybrid RAG)** and free-tier **Groq LPU** (lightning-fast `<1s` primary) with automatic **Google Gemini** fallback + live `/models` auto-discovery (zero API bills):

- **Ask Lumi (Homepage & Project-Scoped Hybrid RAG):** Floating animated waving owl companion available both on the **Homepage (`/dashboard`)** (searching across every project assigned to the signed-in user, including their tasks, collaborators, and attached documents) and inside each **Project workspace** — with clickable `[1]`, `[2]` source citations that jump straight to the referenced task, persistent per-user chats, and a dedicated **Delete chat** button.
- **Owner Agentic Task Planner (*Plan with Lumi*):** Owner-only tab inside **Add Tasks** where you describe a high-level research goal in plain English. Lumi runs a bounded read-only tool loop inspecting team members, existing tasks, and project knowledge, then presents an editable human-in-the-loop preview (tasks, subtasks, sequential locks, shared multi-assignees, due dates) before committing anything.
- **One-Click *Catch Me Up* & Thread Summarizer:** Instant health briefing on any project or individual task thread combining deterministic analytics (overdue tasks, sequential head blockers, incomplete shared sign-offs, recent uploads/comments) with a concise Lumi summary.
- **`@lumi` / `@bot` In-Comment Assistant:** Mention `@lumi` or `@bot` inside any task comment to ask about that task's discussion or attached PDFs/DOCX/notes; Lumi replies directly in the thread with its avatar and immutable `AI` badge.
- **Smart Daily Bottleneck & Morning Digest:** Extends the daily Vercel cron job to detect overdue items, stalled sequential chains, and pending shared sign-offs across active projects and send one concise morning brief per Owner (with atomic once-per-day deduplication).
- **Voice-to-Text Dictation (English & Bangla):** Built-in microphone dictation across Ask Lumi, Plan with Lumi, project/task descriptions, and comment/reply boxes powered by free-tier **Groq Whisper (`whisper-large-v3-turbo`)** + language-preserving sentence polishing, with live audio waveform, `Auto | EN | বাং` language toggle, and live browser preview.
- **Per-Project AI Privacy Toggle:** Owners can switch **AI: Off** on any sensitive or unpublished manuscript to block AI endpoints and immediately purge that project's indexed RAG chunks.

### 🔬 Academic Research Project Management
- **Multi-Select AI/ML Research Domains & Instant Dashboard Search:** Tag projects across 26 predefined AI/ML domains (`Medical AI`, `Computer Vision`, `LLMs`, `RAG & Agentic AI`, `Federated Learning`, `Time Series & Signal Processing`, `Quantum ML (QML)`, etc.), search instantly by title, keyword, journal/conference name, domain, status, or collaborator (`/` shortcut), and combine with the `Domain → Venue → Status` filter bar.
- **Target Venue Categories & Journal Quartiles (Q1–Q4):** Categorize and filter manuscripts across *International Conferences*, *International Journals (Q1–Q4)*, and *A\* Conferences*.
- **Direct Project Files, Starred Highlights & Meetings:** Upload reference documents directly onto projects, star key task attachments into the project overview, and schedule meetings with a reusable permanent Google Meet link, live status transitions, and automated reminders.
- **Publication Lifecycle Tracking & Realtime Sync:** Track *Ongoing*, *Submitted*, *Revision*, *Accepted*, *Rejected*, and *Published* statuses with Supabase Realtime keeping dashboards, tasks, shared sign-offs, comments, attachments, meetings, profiles, and notifications updated live.

### 📋 Sequential Pipelines & Multi-Assignee Shared Tasks (Model B)
- **Owner-Only Multi-Assignee Shared Tasks (Model B — Individual Sign-Off):** Owners can assign a single task (and its subtasks) to multiple collaborators. Each assignee signs off their own part independently; the overall task flips to completed only when all assignees sign off (or via Owner override).
- **Enforced Sequential Dependencies & Re-Lock Safeguards:** Subsequent sequential milestones remain locked until prerequisites finish; unchecking a completed sequential task warns and reverts downstream sequential tasks (including clearing downstream shared sign-offs).
- **Task Attachments (10 MB) & Extraction:** Upload PDFs, DOCX, TXT, Markdown, CSV, LaTeX, JSON, and code files privately to Supabase Storage with automatic RAG text indexing. Any task assignee can upload/download; deletion is strictly restricted to uploader or Owner.
- **Threaded Discussions & Notifications:** Nested task comments with real-time in-app and email notifications (shared tasks notify all co-assignees on assignment, sign-offs, comments, file uploads, and due-date reminders).

### 👥 User Management & Modern Theme
- **Role-Based Access Control:** Strict separation between **Owner (Principal / Lab Lead)** and **Collaborators**, with invite-only 6-digit OTP onboarding, self-service password reset, account deactivation/reactivation, and profile avatars/affiliations.
- **Scholarly Midnight Navy & Glacial Light UI:** Deep Midnight Navy (dark) and Cool Glacial Mist-Blue (light) palette with Clinical Cerulean highlights, gliding top-lamp navigation spotlight, perimeter-trace inputs, liquid-sweep buttons, and full mobile/tablet/desktop responsiveness.

---

## 🛠️ Technology Stack

- **Framework:** [Next.js 16](https://nextjs.org/) (App Router, Server Actions, React 19, TypeScript)
- **Styling & Motion:** [Tailwind CSS v4](https://tailwindcss.com/), [Framer Motion](https://www.framer.com/motion/), [Lucide React](https://lucide.dev/)
- **Database, Auth, Storage & Vector Search:** [Supabase](https://supabase.com/) (PostgreSQL, `pgvector`, RLS, Realtime, private Storage buckets)
- **Free-Tier AI & Document Parsing:** Native `fetch` gateway for **Groq** + **Google AI Studio (Gemini)**, `unpdf` (PDF extraction), `fflate` (streaming DOCX extraction), `zod` validation
- **Email & Scheduling:** [Resend](https://resend.com/) / Gmail SMTP (`nodemailer`), Vercel Cron

---

## 🚀 Getting Started

### Prerequisites

- **Node.js** v20+
- A free [Supabase](https://supabase.com/) project
- Free API keys (no credit card required) from [Google AI Studio](https://aistudio.google.com/apikey) and [Groq Console](https://console.groq.com/keys) for Lumi AI
- [Resend](https://resend.com/) or Gmail App Password *(optional for local testing)*

### Installation

1. **Clone & install dependencies:**
   ```bash
   git clone https://github.com/MeherajHasan/Colab-With-Hasan.git
   cd Colab-With-Hasan
   npm install
   ```

2. **Configure Environment Variables:**
   Copy `.env.example` to `.env.local` and fill in your credentials:
   ```env
   # Supabase (Project Settings → API)
   NEXT_PUBLIC_SUPABASE_URL=https://<your-project-ref>.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key
   SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key

   # Email (Gmail App Password or Resend)
   GMAIL_USER=
   GMAIL_APP_PASSWORD=
   RESEND_API_KEY=
   RESEND_FROM_EMAIL=

   # Vercel Cron Secret
   CRON_SECRET=

   # Lumi AI / RAG & Agentic Workflows (FREE tiers, no credit card)
   GEMINI_API_KEY=
   GROQ_API_KEY=
   OPENROUTER_API_KEY= # optional 3rd free-tier fallback
   ```

3. **Initialize Supabase Database:**
   Open **Supabase Dashboard → SQL Editor** and run these migrations in order:
   1. [`supabase-schema.sql`](./supabase-schema.sql)
   2. [`supabase/migrations/2026-11-08-otp-attempt-limit.sql`](./supabase/migrations/2026-11-08-otp-attempt-limit.sql)
   3. [`supabase/migrations/2026-11-08-nice-to-have.sql`](./supabase/migrations/2026-11-08-nice-to-have.sql)
   4. [`supabase/migrations/2026-11-08-profiles-realtime.sql`](./supabase/migrations/2026-11-08-profiles-realtime.sql)
   5. [`supabase/migrations/2026-11-22-multi-assignee.sql`](./supabase/migrations/2026-11-22-multi-assignee.sql)
   6. [`supabase/migrations/2026-11-23-ai-rag-agents.sql`](./supabase/migrations/2026-11-23-ai-rag-agents.sql)
   7. [`supabase/migrations/2026-11-26-privacy-isolation-hardening.sql`](./supabase/migrations/2026-11-26-privacy-isolation-hardening.sql)
   8. [`supabase/migrations/2026-11-26-project-meetings.sql`](./supabase/migrations/2026-11-26-project-meetings.sql)
   9. [`supabase/migrations/2026-11-27-project-files-and-stars.sql`](./supabase/migrations/2026-11-27-project-files-and-stars.sql)
   10. [`supabase/migrations/2026-11-27-research-domains.sql`](./supabase/migrations/2026-11-27-research-domains.sql)
   11. [`supabase/migrations/2026-11-28-public-repo-rls-hardening.sql`](./supabase/migrations/2026-11-28-public-repo-rls-hardening.sql)
   12. [`supabase/migrations/2026-11-28-voice-transcribe-quota.sql`](./supabase/migrations/2026-11-28-voice-transcribe-quota.sql) *(optional — adds dedicated `'transcribe'` quota tag)*

4. **Start the Development Server:**
   ```bash
   npm run dev
   ```
   Visit [http://localhost:3000](http://localhost:3000).

---

## 🚢 Deployment (Vercel)

1. Push to **GitHub** and import into **[vercel.com](https://vercel.com)**.
2. In **Settings → Environment Variables**, add all keys from `.env.local` (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, email keys, `CRON_SECRET`, `GEMINI_API_KEY`, `GROQ_API_KEY`) across **Production** and **Preview**.
3. Deploy and add your live domain under **Supabase → Authentication → URL Configuration**.

---

## 🔒 Security & Privacy

- **Strict Multi-Tenant RLS & Server-Only Secret Isolation:** All secret-bearing modules (`admin.ts`, `email.ts`, `lib/ai/*`) enforce build-time `import 'server-only'`. API keys are sent strictly in HTTP headers (never URLs, logs, or client bundles).
- **AI Hardening:** Per-project `ai_enabled` privacy kill-switch, `<untrusted_data>` prompt-injection envelopes, immutable `comments.is_ai` RLS policies, same-origin CSRF + streaming body caps on `/api/ai/*`, fail-closed daily quotas & reindex cooldowns, and streaming DOCX zip-bomb / PDF page & timeout guards.
- **HTTP Security Headers & Auth Hygiene:** `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `HSTS`, `CSP` (`frame-ancestors 'none'`), SHA-256 hashed OTPs with brute-force limits, and constant-time SHA-256 cron verification.

---

## 📄 License

This project is licensed under the [MIT License](./LICENSE).
