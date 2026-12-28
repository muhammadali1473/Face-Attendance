# Showcase cheat sheet: demo, checklist, questions

Team: Muhammad Ali, Hamza Shaukat, Inzimam

---

## A. Before the showcase (do these tonight)

1. **Push the latest code.** Two-step sign-in is built but only works on the live site after it is committed and pushed. Wait for the Vercel deploy to show Ready.
2. **Set up two-step sign-in once** on the admin account: sign in, scan the QR code with Google or Microsoft Authenticator, type the code. **Save the text key** shown under the QR code somewhere safe. Test it by signing out and in again.
3. **Turn the blink check on:** Settings page -> Blink check -> tick "Required by default" and save (an admin can edit it). It is off by default.
4. **Test the camera** on the laptop you will use, in the same browser and room. Allow camera permission. Have good light.
5. **Register 2 or 3 team members' faces** in advance so the demo is quick, and check each is recognised.
6. **Check the timetable** has a class for today, or start a class by hand.
7. **Take a backup:** a short screen recording of the whole demo and 4 screenshots (classroom screen, course report, Security page, audit log). If the internet or camera fails you can still show them.
8. **Charge the laptop and phone** (the phone holds the authenticator app).
9. Open these tabs ready: live site, `/admin/security`, GitHub repository, `docs/SECURITY.md`.

**Do not demo the lockout on a real account.** It would lock that email for 15 minutes. Use a made-up email such as `test@example.com`.

---

## B. Five-minute demo script

1. **(30 s) The problem and idea.** "Roll call wastes class time and allows proxy attendance. We built a camera-based system. The face is turned into numbers inside the browser; no photo is kept."
2. **(60 s) Sign in as admin with two steps.** Password, then the 6-digit code. Say: "Admins need a second step, and the database enforces it too."
3. **(60 s) Classroom screen.** Open it, let a registered student face the camera, show the green banner and the name appearing as present. If the blink check is on, show the blink.
4. **(45 s) Register a new student.** Class page -> Register a student -> name, roll number, consent -> five head positions -> marked present automatically.
5. **(45 s) Course report.** Today and timetable, period filter (semester or year), class history, the grid of P, L, A. Download CSV.
6. **(60 s) Security page.** Show failed sign-ins and the audit log. Change one mark by hand (Present -> Late) and refresh the log to show the entry with who, when, old and new.
7. **(30 s) Lockout.** In a private window, enter wrong passwords for a fake email; after 5 it says "Too many failed attempts".

---

## C. Questions they may ask in Web Development

**Q: What stack did you use and why?**
Next.js 16 with React 19 and TypeScript for the frontend and the API in one project, Tailwind for styling, Supabase (Postgres and Auth) for data and sign-in, Vercel for hosting. One codebase, automatic deployment, and no server for us to maintain.

**Q: What is the difference between a Server Component and a Client Component?**
A Server Component runs on the server and sends ready HTML, good for data pages. A Client Component runs in the browser and is needed for interaction such as the camera, forms and buttons.

**Q: How does face recognition work in the browser?**
face-api detects the face and produces a 128-number descriptor. We compare it with the stored descriptors of the class; the closest one under a distance of 0.5 is the match. Nothing is uploaded except numbers.

**Q: Where is the data stored?**
In PostgreSQL on Supabase: users, courses, terms, timetable, classes, attendance, and face descriptors.

**Q: How do you handle authentication and sessions?**
Supabase Auth issues a token stored in a cookie. A proxy refreshes it on every request. Pages check the role on the server and redirect if it is wrong.

**Q: How is the site deployed?**
We push to GitHub and Vercel builds and publishes automatically over HTTPS.

**Q: Is it responsive?**
Yes. Layouts use Tailwind breakpoints; wide tables scroll sideways on a phone.

**Q: How do you handle errors and slow networks?**
Login has a 20-second timeout and clear messages; failed requests never freeze the button; the registration flow shows what went wrong.

**Q: What would you improve?**
Open the student portal, add notifications, and add automated tests.

---

## D. Questions they may ask in Information Security

**Q: What security did you apply?**
Layered: authentication (hashed passwords, 8+ characters, brute-force lockout, two-step sign-in for admins); authorization (roles plus Row Level Security in the database); accountability (audit log); privacy (numbers not photos, consent); anti-spoofing (blink check); transport and browser protections (HTTPS, security headers); secret handling (service key only on the server).

**Q: How do you stop password guessing?**
Sign-in goes through our server. Five wrong passwords for one email in 15 minutes locks it for 15 minutes; 30 from one address locks the address. Every attempt is stored and visible to the admin.

**Q: What is two-step sign-in and how did you implement it?**
After the password, the admin types a 6-digit code from an authenticator app (TOTP). We use Supabase's built-in support. It is enforced in the database: once an admin has enrolled, a password-only session is not treated as admin, even if someone calls the database API directly.

**Q: What is Row Level Security?**
Rules written inside the database that decide which rows each user can read or change. Even if our website had a bug, the database still refuses a student reading another student's data.

**Q: How do you protect the face data?**
We store only a 128-number descriptor, never a photo, and only after consent, with the time saved. A student can read only their own template. A teacher gets faces only for the courses they teach, through a checked function.

**Q: Can someone fool it with a photo?**
The blink check stops a held-up photo, and matches must repeat across frames. A video of a blinking face could still pass; stronger liveness (depth or challenge-response) is future work.

**Q: Can a teacher secretly change attendance?**
They can correct a mark, but database triggers log who, when and the old and new value. Nobody, not even an admin, can edit or delete the log through the app.

**Q: Where are secrets kept?**
The powerful service key is only in server code and in Vercel environment variables. It is not in the browser and `.env.local` is not committed to git.

**Q: Which security headers do you send?**
`X-Frame-Options: DENY` (no clickjacking), `X-Content-Type-Options: nosniff`, `Strict-Transport-Security` (HTTPS only), `Referrer-Policy`, and `Permissions-Policy` allowing the camera only for our site.

**Q: Did you test the security?**
Yes. `docs/SECURITY.md` has the test table: lockout after 5 attempts, audit trigger, log cannot be deleted, admin routes return 403 without a session, headers present, two-step flow with right and wrong codes.

**Q: What is the CIA triad in your project?**
Confidentiality: Row Level Security, limited face data. Integrity: checked functions and the audit log. Availability: managed hosting and a lockout that expires.

**Q: What is defence in depth here?**
The same rule is enforced three times: in the page, in the API route and in the database. Two-step sign-in is the example: the page redirects, the API returns 403, and the database refuses.

**Q: What are the weaknesses?**
Blink check is a setting and off by default; no full Content-Security-Policy; descriptors are not encrypted at application level; two-step covers admins only; recovering a lost phone is manual.

**Q: What would you do next to improve security?**
Content-Security-Policy, stronger liveness, two-step for teachers, encrypting face data, and automatic alerts for repeated failed sign-ins.

---

## E. How to explain the project to a teammate in two minutes

1. **Problem:** roll call is slow and can be faked.
2. **Idea:** the camera recognises the face in the browser and the system marks attendance.
3. **Front:** Next.js and React pages: classroom screen, class page, reports, admin.
4. **Back:** Next.js API routes plus Supabase: Postgres, Auth, rules and triggers.
5. **Security:** lockout, two-step for admins, roles and database rules, audit log, no photos.
6. **Proof:** `docs/SECURITY.md` shows what we tested.

Remember three sentences:
- "Faces become numbers in the browser; no photo is stored."
- "The database enforces the rules, not just the website."
- "Every change is logged and the log cannot be edited."
