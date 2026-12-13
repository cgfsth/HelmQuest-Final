# HelmQuest

HelmQuest is a browser-based maritime training system for Davao del Norte State College. It combines navigation lessons, assessed ship handling exercises, and instructor tools for managing coursework and reviewing student results.

![HelmQuest maritime simulator](public/images/helmquest-preview.png)

| Role | Features |
| --- | --- |
| Student | Register and select an instructor, open syllabi and lesson PDFs or video links, complete practical missions and quizzes, review scores and safety deductions, track XP and rank, view training records and leaderboards, and adjust account and simulation settings. |
| Instructor | Review enrollment requests, manage class rosters, view and export results, publish syllabi and lesson materials, build missions and quizzes, add learning buoys and objectives, and configure retakes. |
| Administrator | Review system totals and training activity, manage instructor and student accounts, transfer students, assign syllabi, and search the activity log. |
| All signed-in roles | Receive application notifications relevant to their role and mark them as read or unread. |
| Visitor | Explore the simulator in free-sail mode. |

The simulator covers vessel controls, weather and sea state, charts and headings, collision and safety scoring, docking and anchoring, buoy interactions, and lesson-specific chart and vessel exercises.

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

Use DNSC student email addresses to register real student test profiles. Create or assign an evaluation instructor, approve the student from that instructor's class, and publish a syllabus with at least one complete lesson, practical mission, and quiz. Use designated evaluation accounts and sample records for all three roles.
