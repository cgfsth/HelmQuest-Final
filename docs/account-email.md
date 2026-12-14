# Student and instructor account email

- A student registers with their student ID and an `@dnsc.edu.ph` email address. HelmQuest opens **Verify Your Email** and sends the existing Firebase Auth project's verification email using its default template. After opening the link, the student selects **I've Verified My Email**. The app reloads the Firebase user and refreshes the ID token before requesting a dashboard session. **Resend Verification Email** is available after 60 seconds.
- After the student registers, the instructor opens **Students → Enroll a student**, enters the registered student ID and email address, and selects a published subject they teach. HelmQuest grants access to the subject once both enrollment and email verification are complete. The student opens their assigned subject from **Syllabus & Lessons**.
- An administrator creates an instructor using the instructor's name and email. HelmQuest sends a randomly generated temporary password that expires after 48 hours. At first sign-in, the instructor can only choose a new password. The temporary password stops working after that change. An administrator can resend an invitation from Instructor Management if delivery fails.
- A student or activated instructor can choose **Forgot password?** in their portal. Password reset links expire after 30 minutes and can be used once. An instructor who has an expired temporary password can use the same screen to request a fresh invitation.
- Existing students sign in with their saved password and verify their registered address through Firebase if needed. Their student record, grades, and enrollment stay in the existing Firestore document. The administrator sign-in continues to use its separate backend configuration.

## Configure Firebase student access

The API uses the existing Firebase Admin credential to provision Firebase Auth users and issue custom tokens after checking HelmQuest credentials. The browser uses Firebase's email verification API and hosted verification page. The API validates the refreshed Firebase ID token and issues a student session only after a verified email matches the student's Firebase account and the Firestore enrollment is active. Production student demo accounts are disabled.

Merge [student access rules](../firebase/student-access.firestore.rules) into the existing Firestore rules. Exclude the listed collections from any broader wildcard allowances, since Firestore grants access if any matching rule permits it. Student profiles and training writes go through the API. The rule checks both the verified Firebase identity and active enrollment for direct reads of a student's training records. [Firebase Auth in rules](https://firebase.google.com/docs/rules/rules-and-auth)

## Configure the sender

These settings apply to password resets and instructor invitations. Student verification emails come from Firebase. On the **backend** Render service, set the variables in [backend/.env.example](../backend/.env.example).

| Variable | Value |
| --- | --- |
| `ACCOUNT_EMAIL_PROVIDER` | `gmail` for Gmail API delivery. The default is `resend`. |
| `ACCOUNT_EMAIL_FROM` | Sender such as `HelmQuest <helmquest-sender@gmail.com>` for Gmail, or a verified sender for Resend. |
| `HELMQUEST_PUBLIC_URL` | Public frontend URL used in message links. |
| `AUTH_SESSION_SECRET` | A stable private secret shared by backend instances for signing HelmQuest sessions and student verification challenges. |

### Gmail API

1. Sign in to Google with the Gmail account that will send HelmQuest emails. For a single sender you control, create a Google Cloud project in **Personal mode** and a **Web application** OAuth client with `https://developers.google.com/oauthplayground` as an authorized redirect URI. Enable Gmail API in that project. The students only receive mail, so only the sender account authorizes the Google client. If you use an existing External project in Testing, add the sender as a test user. [Google Auth Platform setup](https://support.google.com/cloud/answer/15544987)
2. In Google's OAuth 2.0 Playground, open the settings and enable **Use your own OAuth credentials**. Enter the project's client ID and secret, use the scope `https://www.googleapis.com/auth/gmail.send`, and authorize with the Gmail account that will send HelmQuest emails. Exchange the authorization code for tokens and copy the **refresh token**. A Gmail refresh token for an external OAuth app in Testing normally expires after seven days. [OAuth Playground](https://developers.google.com/oauthplayground/) · [Google refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
3. In the Render API service's Environment settings, set `ACCOUNT_EMAIL_PROVIDER=gmail`, `ACCOUNT_EMAIL_FROM` to the authorized sender, and `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` to the values from Google. Keep OAuth credentials in Render's backend environment. [Render environments](https://render.com/docs/configure-environment-variables)

### Resend

Set `RESEND_API_KEY` to a sending key and `ACCOUNT_EMAIL_FROM` to a verified sender. The `onboarding@resend.dev` test sender can deliver to the Resend account's own email address. Keep the key on the backend and turn off link tracking for account mail so reset links go straight to HelmQuest. [Resend test sender restrictions](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)

Merge the [account mail rules](../firebase/account-email.firestore.rules) and [activity rules](../firebase/activity.firestore.rules) into the live Firestore rules. Exclude these collections from broader client grants. The backend stores password reset token digests with expiration times and consumes each valid token in a Firestore transaction.

## Verify against the deployed system

Use designated test mailboxes. Register with a DNSC address and confirm the verification screen opens automatically. Open the Firebase email link and select **I've Verified My Email**. Confirm that a verified but unapproved student stays on the verification screen, then enroll the student in a published subject and check again. Confirm that the student can open the assigned subject. Create a test instructor, show the invitation received in their mailbox, and show the required password change before access. Recover each role through Forgot Password and verify that reusing a reset link fails.

The automated tests use a test mail transport and isolated records. Actual inbox delivery requires the production sender configuration.
