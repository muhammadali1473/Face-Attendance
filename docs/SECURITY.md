# Face Attendance: security design and test report

Authors: Muhammad Ali, Hamza Shaukat. Stack: Next.js, Supabase (Postgres with row level security), face-api in the browser, hosted on Vercel.

## 1. What is protected

| Asset | Why it matters |
| --- | --- |
| Attendance records | They count towards a student's result. A forged or erased mark is academic fraud. |
| Face templates | Biometric data. It cannot be changed if it leaks. |
| Accounts and roles | A teacher or admin account can change marks and people. |
| The service key | Bypasses every database rule. Leaking it exposes everything. |

## 2. Who might attack, and how

| # | Threat | Example | Control | Where |
| --- | --- | --- | --- | --- |
| T1 | Spoofing the camera | Holding up a photo of a classmate to be marked present | Blink check (eye aspect ratio) before a face is accepted; match must beat a distance threshold | `src/lib/match.ts`, `src/components/Kiosk.tsx` |
| T2 | Password guessing | A script tries thousands of passwords for a teacher email | Sign-in goes through the server. 5 wrong passwords for one email in 15 minutes locks that email; 30 from one address locks the address. Every attempt is stored. | `src/app/api/login/route.ts`, table `login_attempts` |
| T3 | Weak passwords | A new account uses `123456` | Sign-up requires 8 or more characters | `src/app/api/signup/route.ts` |
| T4 | Reading other people's data | A student calls the database API directly to read other students' attendance or faces | Row level security on every table; a student can read only their own rows; a student can read only their own face template; teachers get the faces of their own course only through a checked database function | `supabase/schema.sql` |
| T5 | Privilege escalation | A student calls the admin routes or edits their own role | Admin routes check the role on the server and answer 403; the role column can only be changed through `/api/admin/role` | `src/lib/roles.ts`, `src/app/api/admin/*` |
| T6 | Dishonest or mistaken edits by staff | A teacher quietly changes a mark | Every hand-made mark, status change, deleted mark, course change and role change is written to an audit log by database triggers. Nobody, including admins, can edit or delete log rows through the app. | tables `audit_log`, triggers `audit_attendance`, `audit_course`, page `/admin/security` |
| T7 | Clickjacking and content sniffing | The site is framed inside another page to trick a click | `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, strict referrer policy, HSTS, camera allowed only for this site | `next.config.ts` |
| T8 | Biometric data leak | The database is copied | Only numeric templates are stored, never photos; consent is recorded with a timestamp; the descriptors are never sent to other students | `face_templates` table |
| T9 | Leaked secret key | The service key is committed or sent to the browser | The key is read only in server code (`createAdminClient`), kept in Vercel environment variables, and `.env.local` is not committed | `src/lib/supabase/server.ts` |

## 3. Tests run and results

| Test | Method | Result |
| --- | --- | --- |
| Lockout | Seven wrong passwords for one email against `/api/login` | Attempts 1 to 5 answered 401 with a countdown; attempts 6 and 7 answered 429 "Too many failed attempts" |
| Good sign-in | Created a throwaway account, signed in through `/api/login`, then deleted it | 200, session cookies set; a wrong password for the same account answered 401 |
| Audit trigger | Changed one attendance mark from present to absent inside a transaction, then rolled back | One `attendance.change` row written with the old and new status and the session; rolled back so no real data changed |
| Log cannot be erased | Ran `DELETE FROM audit_log` as the `authenticated` database role | `permission denied for table audit_log` |
| Admin route without a session | `POST /api/admin/teacher` with no cookie | 403 |
| Protected pages without a session | Requested `/admin` and a course page with no cookie | Redirect to `/login?next=...`, no data in the response |
| Security headers | `curl -I /login` | All five headers present |

## 4. Known limits (not yet addressed)

- **No full Content-Security-Policy.** The face models and Next.js inline scripts need a carefully tuned policy; adding a wrong one would break the camera page.
- **Anti-spoofing is a blink check only.** A video of a blinking face could still pass. Stronger liveness (depth, challenge-response, infrared) is future work.
- **Face templates are not encrypted at the application level.** They sit in the database, protected by row level security and Supabase's disk encryption.
- **Lockout counts are checked before sign-in, not atomically.** Many parallel guesses in the same instant could slip a few extra attempts past the limit before the counter catches up.
- **No multi-factor sign-in** for teacher and admin accounts.
- **Accounts are pre-confirmed** (no email check) so new teachers can start at once; a closed sign-up period or admin approval would be safer.
