import { useState, useEffect } from "react";
import { supabase } from "./supabase";
import "./Login.css";

import pmecImage from "./assets/pmec.jpg";
import logoImage from "./assets/labglass_logo.jpg";
import watermarkLogo from "./assets/hsm-watermark.png";

import photo1 from "./assets/6.webp";
import photo2 from "./assets/5.webp";
import photo3 from "./assets/1122.webp";
import photo4 from "./assets/glass-on-fire.webp";
import photo5 from "./assets/people-working.webp";
import photo6 from "./assets/batchreactors-3000ml-5000ml.webp";

const photos = [
  photo2,
  photo4,
  photo3,
  photo5,
  photo1,
  photo6,
];

// Time each photo stays on screen. The CSS progress bar reads the same value.
const ROTATE_MS = 7000;

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [activePhoto, setActivePhoto] = useState(0);

  // Restarts whenever the photo changes, so clicking an indicator
  // gives that photo a full 7 seconds too.
  useEffect(() => {
    const timeout = setTimeout(() => {
      setActivePhoto((current) => (current + 1) % photos.length);
    }, ROTATE_MS);

    return () => clearTimeout(timeout);
  }, [activePhoto]);

  async function handleLogin(event) {
    event.preventDefault();
    setLoading(true);
    setError("");

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) setError(error.message);
    } catch {
      setError("Unable to sign in. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">

      {/* LEFT: Rotating factory photographs */}
      <section className="login-photo-panel">
        <div className="photo-background">
          {photos.map((photo, index) => (
            <img
              key={index}
              src={photo}
              alt=""
              className={`rotating-photo ${
                activePhoto === index ? "active" : ""
              } ${index === 5 ? "portrait-photo" : ""}`}
            />
          ))}
        </div>

        <div className="photo-shade"></div>

        <div className="photo-caption">
          <span>H.S.MARTIN INDIA PROCESS SYSTEMS (INDIA) PVT. LTD.</span>
          <p>Precision In Every Glass</p>
        </div>

        <div
          className="photo-indicators"
          style={{ "--rotate-ms": `${ROTATE_MS}ms` }}
        >
          {photos.map((_, index) => (
            <button
              key={index}
              type="button"
              aria-label={`Show photo ${index + 1} of ${photos.length}`}
              aria-current={activePhoto === index}
              className={activePhoto === index ? "selected" : ""}
              onClick={() => setActivePhoto(index)}
            />
          ))}
        </div>
      </section>

      {/* RIGHT: Login panel */}
      <section className="login-right-panel">

        {/* AGI / H.S. Martin banner */}
        <img
          className="login-pmec"
          src={pmecImage}
          alt="AGI Group - H.S. Martin India"
        />
        <div className="login-watermark-cluster">
          {Array.from({ length: 12 }).map((_, index) => (
            <img
              key={index}
              src={watermarkLogo}
              alt=""
              className={`watermark-logo watermark-${index + 1}`}
            />
          ))}
        </div>

        <div className="login-form-container">
          <form className="login-card" onSubmit={handleLogin}>

            <div className="login-brand">
              <img src={logoImage} alt="H.S. Martin India" />
            </div>

            <h3>USER LOGIN</h3>
            <p>Exhibition Dashboard</p>

            <label htmlFor="email">Email Address</label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Enter your email"
              autoComplete="email"
              required
            />

            <label htmlFor="password">Password</label>
            <div className="password-field">
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
              >
                {showPassword ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 3l18 18" />
                    <path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4.2 9.5 6-0.4 0.8-1.3 2-2.6 3.2" />
                    <path d="M6.7 6.8C4.6 8.1 3.2 10.2 2.5 12c1 1.8 4.5 6 9.5 6 1.5 0 2.8-0.4 4-1" />
                    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M2.5 12C3.5 10.2 7 6 12 6s8.5 4.2 9.5 6c-1 1.8-4.5 6-9.5 6s-8.5-4.2-9.5-6z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>

            {error && (
              <p className="login-error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" disabled={loading}>
              {loading && <span className="btn-spinner" aria-hidden="true" />}
              {loading ? "Signing in..." : "Login"}
            </button>

          </form>
        </div>

        <div className="login-footer">
          H.S. Martin India
        </div>

      </section>
    </main>
  );
}

export default Login;