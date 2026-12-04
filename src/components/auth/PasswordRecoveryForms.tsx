"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/context/AuthContext";

export function ForgotPasswordForm() {
  const { client, configured } = useAuth();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client) return;
    setBusy(true);
    setError("");
    const redirectTo = `${window.location.origin}/reset-password`;
    const { error: resetError } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo,
    });
    setBusy(false);
    if (resetError) setError(resetError.message);
    else setSent(true);
  }

  return (
    <div className="auth-card">
      {!configured ? (
        <div className="auth-unavailable">
          <h2>Accounts are not connected yet</h2>
          <p>Password recovery will be available when this store’s account service is configured.</p>
        </div>
      ) : sent ? (
        <p className="form-success" role="status">
          If an account exists for that address, a reset link has been requested. Check your inbox and spam
          folder.
        </p>
      ) : (
        <form className="auth-form" onSubmit={submit}>
          <label className="form-field" htmlFor="reset-email">
            <span>Email address</span>
            <input
              id="reset-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="button button-dark auth-submit" type="submit" disabled={busy}>
            {busy ? "Requesting link…" : "Send reset link"}
          </button>
        </form>
      )}
      <p className="auth-switch">
        <Link href="/login">Back to sign in</Link>
      </p>
    </div>
  );
}

export function ResetPasswordForm() {
  const { client, configured, user, loading, passwordRecoveryActive, clearPasswordRecovery } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const exchangedRef = useRef(false);
  const [verifyingLink, setVerifyingLink] = useState(false);
  const [verifiedViaParam, setVerifiedViaParam] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const codeParam = searchParams.get("code");
  const tokenHashParam = searchParams.get("token_hash");
  const typeParam = searchParams.get("type");
  const linkErrorDescription = searchParams.get("error_description");

  useEffect(() => {
    if (!client || exchangedRef.current) return;
    if (linkErrorDescription) {
      setError(linkErrorDescription);
      return;
    }
    if (!codeParam && !(tokenHashParam && typeParam === "recovery")) return;

    exchangedRef.current = true;
    setVerifyingLink(true);
    setError("");

    async function verifyRecoveryParams() {
      try {
        if (tokenHashParam && typeParam === "recovery") {
          const { error: otpError } = await client!.auth.verifyOtp({
            token_hash: tokenHashParam,
            type: "recovery",
          });
          if (otpError) {
            setError(otpError.message);
          } else {
            setVerifiedViaParam(true);
          }
          return;
        }
        if (codeParam) {
          const { error: codeError } = await client!.auth.exchangeCodeForSession(codeParam);
          if (codeError) {
            setError(codeError.message);
          } else {
            setVerifiedViaParam(true);
          }
        }
      } finally {
        setVerifyingLink(false);
      }
    }

    void verifyRecoveryParams();
  }, [client, codeParam, tokenHashParam, typeParam, linkErrorDescription]);

  const recoveryVerified = passwordRecoveryActive || verifiedViaParam;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || !recoveryVerified) return;
    if (password.length < 8 || password !== confirm) {
      setError(password.length < 8 ? "Use at least 8 characters." : "The passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    const { error: updateError } = await client.auth.updateUser({ password });
    setBusy(false);
    if (updateError) {
      setError(updateError.message);
    } else {
      clearPasswordRecovery();
      setSaved(true);
      router.refresh();
    }
  }

  return (
    <div className="auth-card">
      {!configured ? (
        <p className="auth-unavailable">Account service is not connected.</p>
      ) : loading || verifyingLink ? (
        <p role="status">Checking the secure reset link…</p>
      ) : saved ? (
        <div className="form-success">
          <p>Your password has been updated.</p>
          <Link href="/account">Go to your account</Link>
        </div>
      ) : !user || !recoveryVerified ? (
        <div className="auth-unavailable">
          <h2>Reset link not active</h2>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <p>
            {user
              ? "Open the latest password-reset link sent to your email, or change your password from your account settings."
              : "Open the latest reset email in this browser, then try again."}
          </p>
          <div className="auth-required-actions">
            <Link className="button button-dark" href="/forgot-password">
              Request a new link
            </Link>
            {user && (
              <Link className="button button-outline" href="/account">
                Account settings
              </Link>
            )}
          </div>
        </div>
      ) : (
        <form className="auth-form" onSubmit={submit}>
          <label className="form-field" htmlFor="new-password">
            <span>New password</span>
            <input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <label className="form-field" htmlFor="new-password-confirm">
            <span>Confirm new password</span>
            <input
              id="new-password-confirm"
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              required
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="button button-dark auth-submit" type="submit" disabled={busy}>
            {busy ? "Updating…" : "Update password"}
          </button>
        </form>
      )}
    </div>
  );
}
