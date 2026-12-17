# HelmQuest

HelmQuest is a browser-based maritime training system for Davao del Norte State College. It combines navigation lessons, assessed ship handling exercises, and instructor tools for managing coursework and reviewing student results.

![HelmQuest maritime simulator](public/images/helmquest-preview.png)

| Role | Features |
| --- | --- |
| Student | Register, verify a DNSC email, open assigned lessons, complete missions and quizzes, review scores and safety deductions, track XP and rank, view training records and leaderboards, and adjust account and simulation settings. |
| Instructor | Upload class lists, enroll students manually, view and export results, publish syllabi and lesson materials, build missions and quizzes, add learning buoys and objectives, and configure retakes. |
| Administrator | Review system totals and training activity, manage instructor and student accounts, transfer students, assign syllabi, and search the activity log. |
| All signed-in roles | Receive application notifications relevant to their role and mark them as read or unread. |
| Visitor | Explore the simulator in free-sail mode. |

The simulator covers vessel controls, weather and sea state, charts and headings, collision and safety scoring, docking and anchoring, buoy interactions, and lesson-specific chart and vessel exercises.

## Class lists and sign-in

1. In **Students → Upload class list**, select a published subject and preview a file. Use an Excel workbook (.xlsx), CSV or text-based PDF with column headers on each page. Each import supports 150 students and 3 MB. Use official IDs. The [CSV template](public/class-list-template.csv) includes optional middle initials and DNSC email addresses.
2. Select **Import class list** to add or update rows. The browser sends only IDs, names and optional emails. Saved rows appear in **Students → Class list** immediately, including those awaiting signup or verification. Search, filter or export the list there. **Remove from list** removes an unclaimed entry and keeps any student account. After enrollment, the same table shows the student's training record. Imports preserve prior assignments. Review skipped IDs for conflicting details or assignments. Each account supports one instructor and subject assignment.
3. Students register with their ID, full name, DNSC email and password. A matching row enrolls them upon Firebase email confirmation. Already verified accounts can match when the instructor imports the list. Students sign in with an ID or email and password.
4. Student ID determines the class list match. Full names are for display, so spelling differences and missing middle initials do not block enrollment. A blank roster email allows anyone who knows the ID and verifies a DNSC address to claim an available row. Include official DNSC emails when available to restrict each row to a specific mailbox. Students missing from the list can verify and sign in without subject access. Use **Enroll a student** to assign them manually.

Keep the Firestore collection **classListEntries** private to the backend. Merge the rules in [student-access.firestore.rules](firebase/student-access.firestore.rules) into your deployed rules and exclude this collection from broader client grants.

## Run locally

Use Node.js 22, npm, Git LFS, and a current browser with JavaScript and WebGL enabled. A keyboard and mouse are recommended for the simulator. Install LibreOffice on the backend if staff upload PowerPoint materials for conversion.

```sh
git lfs pull
npm ci
npm --prefix backend ci
```

Copy [backend/.env.example](backend/.env.example) to `backend/.env`. Set `PORT=3001`, `API_PREFIX=/api/v1`, and add the frontend origin to `ALLOWED_ORIGINS`. Set `FIREBASE_SERVICE_ACCOUNT_PATH` to your project's service-account JSON outside the repository. Use an isolated Firebase project for evaluation. Set the storage variables in the example to the private bucket used for PDFs, and keep storage credentials on the backend.

Set `AUTH_SESSION_SECRET` to a long random secret. For an administrator account outside local development, set `HELMQUEST_ADMIN_EMAIL` and `HELMQUEST_ADMIN_PASSWORD_HASH` to the designated email and the bcrypt hash of a unique password. Share evaluation credentials through the LMS's designated test-account field.

Start the backend from its directory so it reads its environment file.

```sh
cd backend
npm start
```

In a second terminal, start the frontend from the repository root.

```sh
npm run dev
```

Set `VITE_API_BASE_URL` in the frontend environment if the API uses a different address. Build with `npm run build`. Deploy `dist/` to the web host and the API separately using [backend/Dockerfile](backend/Dockerfile). Set the public API address on the frontend before building, and confirm the public frontend origin is allowed by CORS. Use the designated public frontend URL in the LMS submission.

## Data and deployment

The frontend uses Vue, Vite, Three.js and PDF.js. The backend uses Express, Firebase Admin and Firestore. Private PDF storage supports Supabase or Firebase Storage.

- [Firestore schema](docs/helmquest-schema.dbml) and [data flow](docs/data-flow.md)
- [Syllabus, materials and course deployment](docs/lms-course-interface.md)
- [Audit log and notifications](docs/activity-and-notifications.md)
- [Student and instructor email setup](docs/account-email.md)
- [Final submission evidence and recording plan](docs/final-submission.md)

Use designated evaluation accounts and sample records for all three roles. Have the instructor publish a syllabus with at least one complete lesson, practical mission and quiz. Import the class list and verify the test student's DNSC email, or enroll the verified student manually.
