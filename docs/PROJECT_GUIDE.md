# Face Attendance: complete project guide

**Project team:** Muhammad Ali, Hamza Shaukat, Inzimam
**Live site:** https://face-attendance-uet.vercel.app
**Code:** https://github.com/muhammadali1473/Face-Attendance
**Subjects:** Web Development (project) and Information Security (security analysis of the same system)

---

## 1. One-minute explanation

Face Attendance is a web application that takes class attendance with a camera. A teacher opens the classroom screen, each student steps up to the camera, the browser recognises the face and the student is marked present. Students who never appeared are marked absent when the class closes. Teachers see reports and percentages, and an administrator manages courses, teachers, semesters and security.

**Why it matters:** paper roll calls waste class time and allow proxy attendance (a friend signing for you). A face-based system is quick, hard to fake, and leaves a record that cannot be quietly changed.

---

## 2. What the system does

| Area | What it does |
| --- | --- |
| Classroom screen | Camera runs in the browser. Faces are matched in about a second and the student is marked present, or late after 15 minutes (the time is a setting). |
| Automatic classes | Each course has a weekly timetable. The classroom screen opens and closes classes by itself from it. |
| Registration | A new student is registered at the camera in 5 head positions. Name and roll number are typed, consent is ticked. A face that already exists cannot be registered again under another name. |
| Class page | Present, Late and Absent buttons for every student, so a teacher can correct a mark by hand. A student can also be registered during class and is marked present straight away. |
| Course report | Today and next class, weekly timetable, class history with counts, and a grid of every student against every date. Filter by semester, year, month or any date range. |
| Daily attendance | Every course on one day, with search and status filters. |
| Export | Download a day, a course or one student as a CSV spreadsheet. |
| Warnings | Anyone below the pass mark (75% by default) is flagged. |
| Administration | Create, edit and delete courses; type a teacher's name (a new teacher is created automatically); group theory and lab courses by subject; enrol students; set timetables; manage semesters and terms. |
| Security page | Failed sign-ins, who is locked out, and a tamper-resistant audit log of every change. |

Roles: **student** (portal is closed in this first release), **teacher** (own courses only), **admin** (everything, with two-step sign-in).

---

## 3. Architecture in one picture

```
 Browser (React 19 + face-api)                    Vercel (Next.js 16)                       Supabase
 ───────────────────────────────                 ─────────────────────────────          ─────────────────────────
  camera -> face-api finds the face     fetch    Server Components render pages         Auth (passwords, 2-step codes)
  -> 128 numbers (descriptor)       ───────────> Route Handlers /api/*  ──────────────> Postgres + Row Level Security
  compares with the class gallery               proxy.ts keeps the session fresh        Functions (RPC) and triggers
  -> marks attendance (RPC call)    <─────────── Security headers on every response     Realtime (live attendance)
```

Important idea: **the camera image never leaves the student's computer.** The face is turned into numbers in the browser. Only the numbers are sent or compared.

---

## 4. Frontend (what the user sees)

| Technology | Version | Why we used it |
| --- | --- | --- |
| Next.js (App Router) | 16.5.3 | One framework for pages, server rendering and the API. Fast first load; pages built on the server show data without a spinner. |
| React | 19.3.1 | Component-based interface. Reusable pieces such as the course card, the admin panel and the classroom screen. |
| TypeScript | 5 | Types catch mistakes before the site runs. |
| Tailwind CSS | 4.3.3 | Fast, consistent styling and a layout that works on phone and desktop. |
| face-api (@vladmandic/face-api) | 1.7.15 | Face detection and recognition that runs inside the browser. Models are served from `public/models`. |

Frontend ideas worth naming:
- **Server Components and Client Components.** Pages that only show data run on the server. Interactive parts (camera, forms, admin editing) are client components marked `'use client'`.
- **Suspense and skeletons.** A placeholder appears at once while data loads.
- **Responsive and accessible.** Layout works at phone width. Buttons and tables have labels (`aria-label`, table headers with `scope`) so screen readers work.
- **Forms with validation.** Required fields, date pickers, roll-number pattern, friendly error messages.
- **Timeouts and error handling.** The login page never hangs; it gives up after 20 seconds with a clear message.

Main pages: `/` home, `/login`, `/mfa`, `/teacher` (my classes), `/teacher/course/[id]`, `/teacher/session/[id]` (class page), `/teacher/kiosk` (classroom screen), `/teacher/dashboard`, `/teacher/students`, `/teacher/settings`, `/admin`, `/admin/security`.

---

## 5. Backend (what runs behind the scenes)

| Part | What it is | What it does |
| --- | --- | --- |
| Route Handlers | `src/app/api/*` | Server code for actions that need a secret or a check: `/api/login`, `/api/signup`, `/api/admin/role`, `/api/admin/teacher`, `/api/faces/register`, `/api/faces/walkin`, `/api/export`, `/api/settings`, `/api/students`, `/api/enrollments`. |
| Proxy | `src/proxy.ts` | Runs on every request and keeps the sign-in session fresh. |
| Supabase Auth | Hosted service | Stores accounts and password hashes, issues sign-in tokens, provides authenticator-app (TOTP) codes. |
| PostgreSQL | Hosted database | All the data, with rules attached to every table. |
| Database functions (RPC) | SQL | `mark_attendance`, `close_session`, `close_overdue_sessions`, `sync_sessions`, `course_face_gallery`. Business rules live next to the data. |
| Triggers | SQL | Write the audit log automatically whenever attendance or a course changes. |
| Realtime | Supabase | Live attendance updates on the class page. |
| Hosting | Vercel | Builds and publishes every push to GitHub automatically (HTTPS included). |

### Database tables

| Table | Holds |
| --- | --- |
| `profiles` | Every person: name, role, roll number, student code (FA-00001...) |
| `courses` | Code, name, theory or lab, room, teacher, term |
| `terms` | Semester name with start and end dates |
| `enrollments` | Which student is in which course |
| `course_slots` | Weekly timetable (day, start time, length) |
| `class_sessions` | Each class held (start, end, open or closed) |
| `attendance` | One row per student per class: present, late or absent, how and when |
| `face_templates` | The 128-number face descriptors and the time consent was given |
| `app_settings` | Late-after minutes, pass mark, blink requirement |
| `audit_log` | Tamper-resistant record of changes |
| `login_attempts` | Every sign-in attempt, used for the lockout |

### How a student is recognised

1. Camera frame -> face-api detects the face and produces a **128-number descriptor**.
2. The descriptor is compared with the descriptors of students enrolled in this class. The closest one is the match if its distance is below **0.5**.
3. The match must repeat over several frames (and optionally include a blink) before it counts.
4. The browser calls `mark_attendance`. The database checks that the teacher owns the course and the student is enrolled, then records present or late.
5. When the class ends, `close_session` marks everyone not scanned as absent.

---

## 6. How this helps us (benefits)

- **Saves class time.** No roll call; each student is marked in about a second.
- **Stops proxy attendance.** A face is hard to lend; the optional blink check defeats a held-up photo.
- **Accurate, searchable records.** Percentages, warnings and CSV export are automatic.
- **Accountable.** Every manual change is logged with who and when.
- **Private by design.** No photos are stored, only numbers, and only with consent.
- **Easy to run.** No server to look after: Vercel and Supabase are managed; each push to GitHub updates the live site.
- **Low cost.** Runs on free and student tiers of the hosted services.

---

## 7. Web Development subject: where each topic appears

| Topic from the subject | Where it is in the project |
| --- | --- |
| HTML, CSS, JavaScript | Every page; Tailwind utility classes; TypeScript for the logic |
| Responsive design | Cards and tables adapt from phone to desktop; scrolling tables on small screens |
| Component-based UI (React) | `src/components`: AdminPanel, Kiosk, MfaForm, SiteHeader, StartClassButton |
| Routing | Next.js file-based routes with dynamic segments such as `/teacher/course/[id]` |
| Forms and validation | Login, sign-up, course editor, term form, registration form |
| Client-side and server-side rendering | Server Components for data pages, Client Components for camera and forms |
| REST API design | `src/app/api/*` with proper status codes: 200, 400, 401, 403, 429 |
| Database integration and CRUD | Create, read, update and delete courses, terms, timetable slots, enrollments, attendance |
| Authentication and sessions | Supabase Auth, session cookies refreshed by `proxy.ts`, role-based redirects |
| Fetch / async programming | Camera loop, registration, login with timeout and abort |
| State management | React state and refs for the camera, forms and lists |
| File export | CSV download route |
| Deployment | Vercel, automatic build on every push |
| Version control | Git history on GitHub with a clear message for each change |
| Accessibility | Labels, roles, table headers, keyboard-friendly forms |
| Performance | Server rendering, route prefetch, short-lived caching of profile lookups, paged database reads |

---

## 8. Information Security subject: where each topic appears

| Security concept | How we applied it | Where |
| --- | --- | --- |
| **Confidentiality** | Row Level Security: a student reads only their own rows; teachers only their own courses; face data is limited | `supabase/schema.sql` |
| **Integrity** | Attendance changes only through checked database functions; every change is audited; the log cannot be edited | triggers, `audit_log` |
| **Availability** | Hosted, managed services; login errors handled; lockout lasts 15 minutes, not forever | Vercel, Supabase |
| **Authentication** | Passwords handled by Supabase Auth (hashed); minimum 8 characters for new accounts | `/api/login`, `/api/signup` |
| **Multi-factor authentication** | Admins need an authenticator-app code; enforced in the database as well as the app | `/mfa`, `is_admin()` |
| **Brute-force defence** | 5 wrong passwords for one email in 15 minutes locks that email; 30 from one address locks the address | `/api/login`, `login_attempts` |
| **Authorization / RBAC** | Student, teacher, admin; checked on the server for every protected route | `src/lib/roles.ts` |
| **Least privilege** | A new teacher has no courses and sees no student data until assigned | schema policies |
| **Defence in depth** | The same rule is checked in the page, in the API route and in the database | all three layers |
| **Accountability / non-repudiation** | Audit log: who, what, when, old and new value | `/admin/security` |
| **Privacy and biometrics** | Descriptors only, no photos, consent time stored, data minimisation, one face per person | `face_templates` |
| **Anti-spoofing** | Blink check (eye aspect ratio); matches must repeat across frames | `src/lib/match.ts` |
| **Secure secret handling** | Service key used only in server code, kept in environment variables, never committed | `createAdminClient` |
| **Transport and browser security** | HTTPS with HSTS, no framing, no content sniffing, strict referrer policy, camera allowed only for this site | `next.config.ts` |
| **Input validation** | Types, lengths and formats checked on the server; parameterised queries (no string-built SQL) | API routes |
| **Threat modelling** | Written table of threats and controls, plus a test report | `docs/SECURITY.md` |

### Honest limits (say these before they ask)
- The **blink check is a setting and is off by default**. Turn it on in Settings for the demo.
- A **video of a blinking face** could still pass; stronger liveness (depth or challenge-response) is future work.
- There is **no full Content-Security-Policy yet**; a wrong one would break the camera page.
- **Face descriptors are not encrypted at application level**; they rely on row-level rules and the database provider's disk encryption.
- **Two-step sign-in covers admins only**, and a lost phone needs manual recovery by someone with database access.
- The student portal is **closed in this first release**; teachers and the admin use the system.

---

## 9. Suggested way to share the explanation in the team

Everyone should be able to answer the basics. Suggested split for the showcase:

| Person | Focus | Be ready to explain |
| --- | --- | --- |
| Muhammad Ali | Backend and security | Supabase, RLS, login lockout, two-step sign-in, audit log, deployment |
| Hamza Shaukat | Frontend and face recognition | Next.js and React pages, the classroom screen, how face-api matches a face, registration |
| Inzimam | Demo and testing | Running the live demo, the attendance and reports flow, the test report in `docs/SECURITY.md` |

(Change the roles to match who did what. Each person should still know the one-minute explanation in section 1 and the data-flow picture in section 3.)

---

## 10. Files to read before tomorrow

| File | Use |
| --- | --- |
| `docs/PROJECT_GUIDE.md` | This guide |
| `docs/SHOWCASE_QA.md` | Demo script, checklist and likely questions with answers |
| `docs/SECURITY.md` | Threat model, controls, tests and limits for Information Security |
| `supabase/schema.sql` | Every table, rule, function and trigger |
