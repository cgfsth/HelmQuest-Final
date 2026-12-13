# Student and instructor account email

- A student registers with their student ID and DNSC email and verifies the address through a one-time link. The link expires after 24 hours. Students who still need to verify their address can request a new link from the registration page.
- After the student registers, the instructor opens **Students → Enroll a student**, enters the registered student ID and DNSC email, and selects a published subject they teach. HelmQuest grants access to the subject once both enrollment and email verification are complete. The student opens their assigned subject from **Syllabus & Lessons**.
- An administrator creates an instructor using the instructor's name and email. HelmQuest sends a randomly generated temporary password that expires after 48 hours. At first sign-in, the instructor can only choose a new password. The temporary password stops working after that change. An administrator can resend an invitation from Instructor Management if delivery fails.
- A student or activated instructor can choose **Forgot password?** in their portal. Password reset links expire after 30 minutes and can be used once. An instructor who has an expired temporary password can use the same screen to request a fresh invitation.
- Existing accounts remain usable. The administrator sign-in continues to use its separate backend configuration.

## Configure Resend

On the **backend** Render service, set the variables in [backend/.env.example](../backend/.env.example).

| Variable | Value |
| --- | --- |
| `RESEND_API_KEY` | A sending API key for the Resend account. |
| `ACCOUNT_EMAIL_FROM` | HelmQuest sender address on a verified Resend domain. |
| `HELMQUEST_PUBLIC_URL` | Public frontend URL used in message links. |
| `AUTH_SESSION_SECRET` | A stable private signing secret shared by backend instances. |

Resend requires a verified sending domain for delivery to users. Keep the key on the backend and turn off link tracking for account mail so verification and reset links go straight to HelmQuest. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)

Merge the [account mail rules](../firebase/account-email.firestore.rules) and [activity rules](../firebase/activity.firestore.rules) into the live Firestore rules. Exclude these collections from broader client grants. The backend stores token digests and expiration times and uses a Firestore transaction to consume each token.

## Verify against the deployed system

Use designated test mailboxes. Register a student with their student ID and DNSC email, then enroll that student in a published subject. Open the verification email and confirm the enrollment notice arrives without a refresh and the student can open the assigned subject. Create a test instructor, show the invitation received in their mailbox, and show the required password change before access. Finally, recover each role through Forgot Password and verify that reusing the same link fails.

The automated tests use a test mail transport and isolated records. Actual inbox delivery requires the production sender configuration.
