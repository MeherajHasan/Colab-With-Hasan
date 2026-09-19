# ColabWithHasan 🎓

**ColabWithHasan** is a modern, high-performance research collaboration and academic project management platform built specifically for research advisors, lab leaders, students, and research collaborators. It streamlines research workflows, enforces academic pipeline dependencies, and tracks milestones from ideation to camera-ready publication.

---

## 🌟 Key Features

### 🔬 Academic Research Project Management
- **Target Venue Categories**: Categorize projects under *International Conferences*, *International Journals*, or *A\* Conferences*.
- **Journal Quartiles (Q1–Q4)**: Track and filter journal submissions by JCR ranking quartiles (Q1, Q2, Q3, Q4).
- **Dynamic Publication Statuses**: Track project lifecycle stages: *Targeting*, *In Progress*, *Submitted*, *Revision*, *Accepted*, or *Rejected*.
- **Research Workspace Links**: Quick-access buttons for LaTeX/TeXPage document links, Google Drive folders, and GitHub repositories.
- **Visual Progress Tracking**: Real-time progress indicators reflecting phase completion percentages across the project lifecycle.

### 📋 Sequential Task & Milestone Pipeline
- **Enforced Task Dependencies**: Subsequent workflow phases remain locked until preceding prerequisite tasks are completed.
- **Uncheck & Re-lock Safeguards**: Unchecking an upstream task automatically warns and reverts dependent tasks to maintain pipeline integrity.
- **Hierarchical Subtasks**: Create nested subtasks with progress tracking.
- **Task Assignment**: Assign tasks to team members with automated email notifications.
- **Discussion & Comments**: Threaded comments on each task with inline editing and deletion capabilities.
- **Owner Overrides**: Project owners can add, edit, or delete any task, subtask, or comment at any time.

### 👥 User & Lab Access Management
- **Role-Based Access Control**: Distinguishes between **Owner (Lab Lead / PI)** and **Members (Students & Collaborators)**.
- **Invite via Email**: Onboard new researchers securely using 6-digit one-time password (OTP) verification codes.
- **Account Controls**: Full user lifecycle management including permanent user deletion, account deactivation/reactivation, and forced password resets.
- **Self-Service Password Reset**: Secure OTP-based self-service reset flow.

### 🎨 Design & User Experience
- **Dark Mode First**: Clean, eye-friendly dark palette tailored for long research sessions.
- **Fluid Micro-Animations**: Smooth drawer panels and state transitions powered by Framer Motion.
- **Mobile Responsive**: Fully adaptive dashboard and task management interface across mobile, tablet, and desktop viewports.

---

## 🛠️ Technology Stack

- **Framework**: [Next.js](https://nextjs.org/) (App Router, Server Actions, React 19, TypeScript)
- **Styling**: [Tailwind CSS v4](https://tailwindcss.com/)
- **Database & Auth**: [Supabase](https://supabase.com/) (PostgreSQL with Row Level Security)
- **Email Service**: [Resend](https://resend.com/) (Transactional emails with OTP codes and notification templates)
- **Icons & UI**: [Lucide React](https://lucide.dev/), [Framer Motion](https://www.framer.com/motion/)

---

## 🚀 Getting Started

### Prerequisites

- **Node.js**: v18.18 or later
- **npm**, **yarn**, or **pnpm**
- A free [Supabase](https://supabase.com/) account
- A free [Resend](https://resend.com/) account *(optional for local testing)*

---

### Installation

1. **Clone the repository**:
   ```bash
   git clone https://github.com/<your-username>/ColabWithHasan.git
   cd ColabWithHasan
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Configure Environment Variables**:
   Copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
   Fill in the required credentials:
   ```env
   # Supabase (Settings → API)
   NEXT_PUBLIC_SUPABASE_URL=https://<your-project-ref>.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key
   SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key

   # Resend (Dashboard → API Keys)
   RESEND_API_KEY=your-resend-api-key
   RESEND_FROM_EMAIL=onboarding@resend.dev
   ```

4. **Initialize Supabase Database**:
   - Open your Supabase project dashboard.
   - Go to the **SQL Editor**.
   - Copy and run the contents of [`supabase-schema.sql`](./supabase-schema.sql).

5. **Start the Development Server**:
   ```bash
   npm run dev
   ```
   Visit [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🚢 Deployment (Vercel)

1. Push your repository to **GitHub**.
2. Go to **[vercel.com](https://vercel.com)** and import your repository.
3. In **Settings → Environment Variables**, add:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `RESEND_API_KEY`
   - `RESEND_FROM_EMAIL` (e.g. `onboarding@resend.dev` or your verified domain)
4. Click **Deploy**.
5. After deployment, navigate to your **Supabase Dashboard** → **Authentication** → **URL Configuration**, and add your production Vercel domain to **Site URL** and **Redirect URLs** (`https://your-domain.vercel.app/**`).

---

## 🔒 Security & Privacy

- **Row Level Security (RLS)**: Enforced directly on Supabase PostgreSQL tables to guarantee users only access authorized projects.
- **Service Role Isolation**: Administrative actions (such as user invites and OTP verification) execute strictly server-side via Next.js Server Actions using the Supabase Service Role API.
- **Hashed OTPs**: Verification and reset tokens are hashed with SHA-256 before storage in the database.

---

## 📄 License

This project is licensed under the [MIT License](./LICENSE).
