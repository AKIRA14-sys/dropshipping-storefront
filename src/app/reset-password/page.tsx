import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetPasswordForm } from "@/components/auth/PasswordRecoveryForms";

export const metadata: Metadata = {
  title: "Choose a new password",
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return (
    <section className="section-wrap auth-page">
      <div className="auth-heading">
        <span className="eyebrow">ACCOUNT SECURITY</span>
        <h1>Choose a new password.</h1>
        <p>Use at least eight characters. Your reset link must be opened in this browser.</p>
      </div>
      <Suspense
        fallback={
          <div className="auth-card">
            <p role="status">Checking the secure reset link…</p>
          </div>
        }
      >
        <ResetPasswordForm />
      </Suspense>
    </section>
  );
}
