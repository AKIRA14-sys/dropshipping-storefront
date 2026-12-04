import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/PasswordRecoveryForms";

export const metadata: Metadata = {
  title: "Reset password",
  robots: { index: false, follow: false },
};

export default function ForgotPasswordPage() {
  return (
    <section className="section-wrap auth-page">
      <div className="auth-heading">
        <span className="eyebrow">ACCOUNT SECURITY</span>
        <h1>Reset your password.</h1>
        <p>We’ll send a password-reset link to the email on your account.</p>
      </div>
      <ForgotPasswordForm />
    </section>
  );
}
