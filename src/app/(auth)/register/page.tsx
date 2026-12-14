"use client";

import { useState, useEffect, useRef } from "react";
import { useHydrated } from "@/components/ui/use-hydrated";
import Link from "next/link";
import { UserPlus, CheckCircle, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "@/i18n";
import {
  authEntryMessages,
  authEntryRoleKey,
  type AuthEntryMessage,
  type AuthEntryFeedback,
} from "@/i18n/auth-entry";
import { replaceWithFreshDocument } from "@/lib/auth-navigation";
import { FamilyCodeEntry } from "@/components/auth/FamilyCodeEntry";
import { useFamilyCodeEntryText } from "@/i18n/family-code-entry";
import {
  pendingJoinPath,
  rememberPendingJoin,
  withJoinRedirect,
} from "@/lib/pending-join";

export default function RegisterPage() {
  const { t } = useTranslation();
  const copy = (key: AuthEntryMessage, params?: Record<string, string>) =>
    t(key, params, authEntryMessages);
  const codeText = useFamilyCodeEntryText();
  // A family code from /join, kept through verify email and the first sign-in.
  const [joinPath, setJoinPath] = useState<string | null>(null);
  const [showVerificationNotice, setShowVerificationNotice] = useState(false);
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent">(
    "idle",
  );
  const [email, setEmail] = useState("");
  // One switch shows both password fields, so a typo is easy to spot.
  const [showPassword, setShowPassword] = useState(false);
  // Uncontrolled DOM values preserve password-manager autofill without events.
  // Invitation authority stays in state and overrides FormData on submission.
  const emailInput = useRef<HTMLInputElement>(null);
  const [emailLocked, setEmailLocked] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<{
    familyName: string;
    role: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  // Do not allow a native pre-hydration submit to serialize passwords into
  // a GET URL before React owns this form.
  const hydrated = useHydrated();
  const [error, setError] = useState<AuthEntryFeedback | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");
    const pendingJoin = token ? null : pendingJoinPath(params.get("redirect"));
    if (pendingJoin) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL after hydration; the server render cannot see it
      setJoinPath(pendingJoin);
      rememberPendingJoin(pendingJoin);
    }
    if (!token) return;
    setInviteToken(token);
    fetch(`/api/family/invites/preview?token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          setError(
            data.error ? { raw: data.error } : { owned: "inviteInvalid" },
          );
          return;
        }
        setEmail(data.email);
        if (emailInput.current) emailInput.current.value = data.email;
        setEmailLocked(true);
        setInvitation({ familyName: data.familyName, role: data.role });
      })
      .catch(() => setError({ owned: "inviteLoadFailed" }));
  }, []);

  // "Sign in" keeps an email invite (the login page sends ?token= on to /join).
  const loginHref = inviteToken
    ? `/login?token=${encodeURIComponent(inviteToken)}`
    : withJoinRedirect("/login", joinPath);

  const handleRegister = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Password managers can fill fields without firing React change events.
    // Read their current values before any state update re-renders the form.
    const fields = new FormData(e.currentTarget);
    const name = String(fields.get("name") ?? "");
    const submittedEmail = emailLocked
      ? email
      : String(fields.get("email") ?? "");
    const password = String(fields.get("password") ?? "");
    const confirmPassword = String(fields.get("confirmPassword") ?? "");
    setEmail(submittedEmail);
    setLoading(true);
    setError(null);

    if (password !== confirmPassword) {
      setError({ shared: "auth.passwordMismatch" });
      setLoading(false);
      return;
    }

    if (password.length < 8) {
      setError({ shared: "auth.passwordTooShort" });
      setLoading(false);
      return;
    }

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: submittedEmail,
          password,
          name,
          ...(inviteToken ? { inviteToken } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(
          data.error
            ? { raw: data.error }
            : { shared: "auth.registrationFailed" },
        );
        return;
      }

      setError(null);
      if (data.joinedFamily) {
        replaceWithFreshDocument("/dashboard");
        return;
      }
      setShowVerificationNotice(true);
    } catch (err) {
      setError({ shared: "auth.unexpectedError" });
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setResendState("sending");
    try {
      // Always answers 200 whether or not the account exists; nothing to
      // surface beyond the confirmation state.
      await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
    } catch {
      // Transport error — the endpoint's own retries/rate limits apply.
    }
    setResendState("sent");
  };

  if (showVerificationNotice) {
    return (
      <div className="auth-page">
        <div className="auth-panel text-center">
          <div className="flex justify-center mb-6">
            <div className="w-16 h-16 bg-[var(--success)] rounded-[var(--radius-xl)] flex items-center justify-center shadow-[var(--shadow-md)]">
              <CheckCircle className="w-8 h-8 text-white" />
            </div>
          </div>
          <div className="card-apple p-6">
            <h1 className="text-title-2 mb-2">{copy("checkEmail")}</h1>
            <div className="mb-6">
              <p className="text-[15px] text-[var(--label-secondary)]">
                {copy("verificationGuidance")}
              </p>
              {email && (
                <p
                  data-testid="register-sent-to"
                  className="text-[15px] font-semibold text-[var(--label-primary)] mt-2 break-words"
                >
                  {copy("sentTo", { email })}
                </p>
              )}
            </div>
            <Link
              href={loginHref}
              className="btn-filled w-full py-3"
            >
              {copy("signIn")}
            </Link>
            <button
              type="button"
              className="btn-plain w-full py-3 mt-3"
              onClick={handleResend}
              disabled={resendState !== "idle"}
            >
              {resendState === "sent"
                ? copy("resendComplete")
                : resendState === "sending"
                  ? copy("sending")
                  : copy("resend")}
            </button>
            {!emailLocked && (
              <button
                type="button"
                className="btn-plain w-full py-3 mt-3"
                onClick={() => {
                  setShowVerificationNotice(false);
                  setResendState("idle");
                }}
              >
                {copy("wrongEmail")}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-panel">
        <div className="card-apple p-6">
          <div className="auth-heading">
            <h1 className="text-title-2">{t("auth.createAccount")}</h1>
            <p className="text-[15px] text-[var(--label-secondary)] mt-1">
              {invitation
                ? copy("invitation", {
                    familyName: invitation.familyName,
                    role: authEntryRoleKey(invitation.role)
                      ? copy(authEntryRoleKey(invitation.role)!)
                      : invitation.role,
                  })
                : t("auth.createAccountSubtitle")}
            </p>
            {/* Answers "what does it cost?" before the form (O-23). */}
            <p
              data-testid="register-price"
              className="text-[13px] font-semibold text-[var(--label-secondary)] mt-2"
            >
              {t("auth.freeDuringBeta")}
              {" · "}
              {t("auth.noPaymentDetails")}
            </p>
            {joinPath && (
              <p
                data-testid="register-join-note"
                className="text-[15px] text-[var(--label-secondary)] mt-2"
              >
                {codeText("joinAfterSignUp")}
              </p>
            )}
          </div>

          <form method="post" onSubmit={handleRegister} className="space-y-4">
            {error && (
              <div
                role="alert"
                className="bg-[var(--danger-tint)] text-[var(--danger-text)] text-[15px] rounded-[var(--radius-md)] px-4 py-3"
              >
                {"raw" in error
                  ? error.raw
                  : "shared" in error
                    ? t(error.shared)
                    : copy(error.owned)}
              </div>
            )}

            <div>
              <label htmlFor="name" className="label-apple">
                {t("auth.fullName")}
              </label>
              <input
                id="name"
                name="name"
                type="text"
                required
                autoComplete="name"
                className="input-apple"
                placeholder={copy("namePlaceholder")}
              />
            </div>

            <div>
              <label htmlFor="email" className="label-apple">
                {t("auth.email")}
              </label>
              <input
                id="email"
                name="email"
                type="email"
                required
                autoComplete="username"
                ref={emailInput}
                defaultValue={email}
                onChange={(e) => setEmail(e.target.value)}
                onInput={(e) => setEmail(e.currentTarget.value)}
                className="input-apple"
                placeholder={copy("emailPlaceholder")}
                readOnly={emailLocked}
              />
            </div>

            <div>
              <label htmlFor="password" className="label-apple">
                {t("auth.password")}
              </label>
              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="input-apple pr-12"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 flex min-h-11 min-w-11 items-center justify-center text-[var(--label-tertiary)] hover:text-[var(--label-primary)] transition-colors"
                  aria-label={copy(
                    showPassword ? "hidePassword" : "showPassword",
                  )}
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Eye className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              <p className="text-[13px] text-[var(--label-tertiary)] mt-2">
                {t("auth.passwordHint")}
              </p>
            </div>

            <div>
              <label htmlFor="confirmPassword" className="label-apple">
                {t("auth.confirmPassword")}
              </label>
              <input
                id="confirmPassword"
                name="confirmPassword"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                className="input-apple"
                placeholder="••••••••"
              />
            </div>

            <div className="flex items-start gap-2.5 pt-1">
              <label
                htmlFor="terms"
                className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded focus-within:ring-2 focus-within:ring-[var(--accent)]"
              >
                <input
                  id="terms"
                  type="checkbox"
                  required
                  className="h-4 w-4 rounded border-[var(--surface-separator)] bg-[var(--surface-fill)] accent-[var(--accent)]"
                />
              </label>
              <label
                htmlFor="terms"
                className="min-h-11 py-2 text-[13px] text-[var(--label-secondary)] leading-4"
              >
                {t("auth.agreeToTerms")}{" "}
                <Link
                  href="/terms"
                  className="text-[var(--accent)] hover:underline"
                >
                  {t("auth.termsOfService")}
                </Link>{" "}
                {t("auth.and")}{" "}
                <Link
                  href="/privacy"
                  className="text-[var(--accent)] hover:underline"
                >
                  {t("auth.privacyPolicy")}
                </Link>
              </label>
            </div>

            <button
              type="submit"
              disabled={!hydrated || loading}
              className="btn-filled w-full py-3"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <span className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full" />
                  {t("auth.creatingAccount")}
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <UserPlus className="w-4 h-4" />
                  {t("auth.createAccountBtn")}
                </span>
              )}
            </button>
          </form>

          <div className="mt-4 text-center">
            <p className="text-[15px] text-[var(--label-secondary)]">
              {t("auth.alreadyHaveAccount")}{" "}
              <Link
                href={loginHref}
                className="btn-plain inline-flex min-h-11 items-center py-1 px-2 -my-1"
              >
                {t("auth.signInLink")}
              </Link>
            </p>
            {!joinPath && !inviteToken && (
              <FamilyCodeEntry
                className="text-[15px] text-[var(--label-secondary)]"
                linkClassName="btn-plain py-1 px-2 -my-1"
              />
            )}
          </div>
        </div>

        <div className="text-center mt-6">
          <p className="text-[13px] text-[var(--label-tertiary)]">
            {t("auth.bySigningUp")}
          </p>
        </div>
      </div>
    </div>
  );
}
