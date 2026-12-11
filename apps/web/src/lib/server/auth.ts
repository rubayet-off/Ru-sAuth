import { after } from "next/server";
import nodemailer from "nodemailer";
import { Pool } from "pg";

import { createAuth, type ImageConfig, type OAuthConfig } from "@rusauth/core";
import { nodemailerEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";
import { postgresAdapter } from "@rusauth/core/postgres";
import { cloudinaryStorage } from "@rusauth/core/storage";

import { codeTemplate, emailChangedNotice } from "./email-templates";

/**
 * Everything RusAuth needs, in one place. This file is the whole server-side
 * integration of the package; the rest of the site only calls it.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example).`);
  return value;
}

const APP_URL = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");

/* ------------------------------ Database ------------------------------ */

const globalForDb = globalThis as typeof globalThis & { rusauthPool?: Pool };

function isLocal(connectionString: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "::1"].includes(new URL(connectionString).hostname);
  } catch {
    return false;
  }
}

function createPool(): Pool {
  const connectionString = required("DATABASE_URL");
  const max = Number(process.env.DATABASE_POOL_MAX);

  const pool = new Pool({
    connectionString,
    ssl: isLocal(connectionString) ? false : { rejectUnauthorized: true },
    max: Number.isInteger(max) && max >= 1 && max <= 20 ? max : 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 15_000,
  });

  pool.on("error", (error) => console.error("[db] idle client error", error));
  return pool;
}

// One pool per server instance, also across hot reloads in development.
export const pool = globalForDb.rusauthPool ?? createPool();
globalForDb.rusauthPool = pool;

/* -------------------------------- Email ------------------------------- */

const transport = nodemailer.createTransport({
  service: "gmail",
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

/* --------------------------------- Auth ------------------------------- */

const signUpEnabled = process.env.SIGN_UP_ENABLED !== "false";

const googleConfigured = !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;
const cloudinaryConfigured =
  !!process.env.CLOUDINARY_CLOUD_NAME && !!process.env.CLOUDINARY_API_KEY && !!process.env.CLOUDINARY_API_SECRET;

const oauth: OAuthConfig | undefined = googleConfigured
  ? {
      google: {
        clientId: required("GOOGLE_CLIENT_ID"),
        clientSecret: required("GOOGLE_CLIENT_SECRET"),
        redirectURI: `${APP_URL}/api/auth/oauth/google/callback`,
        prompt: "select_account",
      },
    }
  : undefined;

const image: ImageConfig | undefined = cloudinaryConfigured
  ? {
      storage: cloudinaryStorage({
        cloudName: required("CLOUDINARY_CLOUD_NAME"),
        apiKey: required("CLOUDINARY_API_KEY"),
        apiSecret: required("CLOUDINARY_API_SECRET"),
        // Big photos are scaled down by Cloudinary before they are stored.
        transformation: "c_limit,w_1024,h_1024",
      }),
      formats: ["png", "jpg"],
      maxBytes: 10 * 1024 * 1024,
      folder: "rusauth/avatars",
    }
  : undefined;

export const auth = createAuth({
  secret: required("AUTH_SECRET"),
  database: postgresAdapter(pool),
  email: {
    adapter: nodemailerEmail(transport, { from: `Ru'sAuth <${process.env.EMAIL_USER ?? ""}>` }),
    appName: "Ru'sAuth",
    templates: {
      "email-verification": codeTemplate,
      "password-reset": codeTemplate,
      "add-password": codeTemplate,
      "change-email": codeTemplate,
      "confirm-change-email": codeTemplate,
      "confirm-delete-account": codeTemplate,
    },
    notices: { "email-changed": emailChangedNotice },
  },

  // At least 8 characters with a letter, a number and a symbol.
  password: {
    policy: { minLength: 8, require: { letter: true, number: true, symbol: true } },
  },

  // SIGN_UP_ENABLED=false closes public sign-up: accounts are then made
  // with `npm run make-admin` or auth.admin.createUser.
  signUp: { enabled: signUpEnabled },

  // Roles: every new account is a "user"; give "admin" with `npm run make-admin`.
  roles: { user: [], admin: ["*"] },
  defaultRole: "user",

  // The demo's own choices for sensitive actions. Another site can pick
  // ["email-code"], ["password"] or "none" instead.
  account: {
    changeEmail: { confirmWith: ["password", "email-code"] },
    deleteAccount: { confirmWith: ["password", "email-code"] },
  },

  oauth,
  image,

  // Emails such as password resets are sent after the response, so the
  // response time does not reveal whether an account exists.
  backgroundTask: (task) => after(task),
});

export const authHandler = createHandler(auth, {
  baseURL: APP_URL,
  oauth: { errorRedirect: "/login" },
});

export const features = { google: googleConfigured, photos: cloudinaryConfigured, signUp: signUpEnabled };
