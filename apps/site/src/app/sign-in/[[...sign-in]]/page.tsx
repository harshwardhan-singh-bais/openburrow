import { SignIn } from "@clerk/nextjs";

// Google and GitHub are switched on in the Clerk dashboard, not here; this page
// shows whichever social connections the Clerk instance has enabled.
export default function SignInPage() {
  return (
    <div className="auth">
      <SignIn />
    </div>
  );
}
