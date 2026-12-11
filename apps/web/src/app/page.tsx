import { Camera, Clock4, Globe, Lock, Mail, Monitor, Trash } from "@mynaui/icons-react";
import Link from "next/link";

import {
  Code,
  DeveloperCard,
  Eyebrow,
  FeatureCard,
  NumberCard,
  Section,
  SiteFooter,
  TopBar,
  card,
  type IconType,
} from "@/components/docs";
import { CodeIcon, GithubIcon, PackageIcon, PenIcon, ShieldIcon, UsersIcon } from "@/components/icons";
import { GITHUB_URL } from "@/components/Navbar";

const HIGHLIGHTS = [
  { value: "4", label: "Packages: core, Next.js, Express and the browser client" },
  { value: "Argon2id", label: "Password hashing, the current OWASP choice" },
  { value: "256-bit", label: "Session tokens, stored only as a hash" },
  { value: "0", label: "Runtime dependencies in the core" },
];

const FEATURES: { icon: IconType; title: string; text: string }[] = [
  { icon: Mail, title: "Sign up with a code", text: "Email and password, confirmed by a 6-digit code sent to the inbox." },
  { icon: Globe, title: "Google sign-in", text: "OAuth 2.0 with PKCE. Links to an existing account only when Google has verified the email." },
  { icon: Monitor, title: "Sessions and devices", text: "Stay signed in, see every device and sign any of them out instantly." },
  { icon: Lock, title: "Password tools", text: "Forgot password, change password, and add a password to a Google account." },
  { icon: UsersIcon, title: "Roles and permissions", text: "Customer, seller, admin, or any roles you define, with escalation blocked." },
  { icon: PenIcon, title: "Account settings", text: "Change name and email, delete the account. Your app picks how users confirm." },
  { icon: Camera, title: "Profile photo", text: "Direct, signed upload to Cloudinary; the real file type and size are checked." },
  { icon: Trash, title: "Real deletion", text: "Deleting an account removes the photo, sessions, codes and roles for good." },
  { icon: Clock4, title: "Any framework", text: "Next.js, Express, Hono, Bun or plain Node, from JavaScript or TypeScript." },
];

const PACKAGES: { name: string; text: string }[] = [
  { name: "@rusauth/core", text: "The engine: accounts, codes, sessions, roles, Google, photos. Plus a ready HTTP API." },
  { name: "@rusauth/next", text: "Mounts the API in a Next.js route and reads the session in Server Components." },
  { name: "@rusauth/express", text: "Mounts the API in Express or plain Node, with route guards for roles." },
  { name: "@rusauth/client", text: "Calls it from any frontend: React, Vue, Svelte, plain JS or a mobile app." },
];

export default function HomePage() {
  return (
    <div id="top" className="min-h-screen bg-[#0E0F12] text-[#EAEAEA]">
      <TopBar
        links={[
          { href: GITHUB_URL, label: "GitHub" },
          { href: "/docs", label: "Docs" },
          { href: "/demo", label: "Live demo", primary: true },
        ]}
      />

      <main className="mx-auto flex max-w-5xl flex-col gap-16 px-4 pb-20 pt-32 sm:px-6 sm:pt-36">
        <header className="flex flex-col gap-6">
          <Eyebrow>Authentication package</Eyebrow>

          <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl md:text-6xl">
            <span className="text-[#BA5B55]">Ru&apos;s</span>Auth
          </h1>

          <p className="max-w-2xl text-base leading-8 text-[#787878] sm:text-lg">
            A secure, self-hosted login system you add to your own website. You keep your database, your email
            provider and your design; Ru&apos;sAuth takes the input, does the security-sensitive work and gives back a
            clear result.
          </p>

          <div className="flex flex-col gap-3 pt-2 sm:flex-row">
            <Link
              href="/demo"
              className="flex items-center justify-center gap-2 border border-[#BA5B55] bg-[#BA5B55] px-6 py-3 text-sm font-medium transition-colors hover:bg-transparent hover:text-[#BA5B55]"
            >
              <span className="leading-none">Try the live demo</span>
            </Link>
            <Link
              href="/docs"
              className="flex items-center justify-center gap-2 border border-[#2A2C32] bg-[#17181C] px-6 py-3 text-sm font-medium transition-colors hover:border-[#BA5B55] hover:text-[#BA5B55]"
            >
              <span className="leading-none">Read the documentation</span>
            </Link>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 border border-[#2A2C32] bg-[#17181C] px-6 py-3 text-sm font-medium transition-colors hover:border-[#BA5B55] hover:text-[#BA5B55]"
            >
              <GithubIcon size={18} stroke={2} />
              <span className="leading-none">GitHub</span>
            </a>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2 md:grid-cols-4">
            {HIGHLIGHTS.map((item) => (
              <NumberCard key={item.label} {...item} />
            ))}
          </div>
        </header>

        <Section
          id="features"
          eyebrow="Features"
          title="Everything around the account"
          intro="Each feature is one function that takes plain input and returns a result, so it works wherever your input or button lives."
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature) => (
              <FeatureCard key={feature.title} {...feature} />
            ))}
          </div>
        </Section>

        <Section
          id="start"
          eyebrow="Get started"
          title="Add it in three steps"
          intro="This is the whole server setup of the demo on this site, shortened."
        >
          <div className="flex flex-col gap-4">
            <Code title="1. Install">{`npm install @rusauth/core @rusauth/next @rusauth/client @node-rs/argon2 pg`}</Code>
            <Code title="2. lib/auth.ts">{`
import { Pool } from "pg";
import { createAuth } from "@rusauth/core";
import { postgresAdapter } from "@rusauth/core/postgres";
import { nodemailerEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";

export const auth = createAuth({
  secret: process.env.AUTH_SECRET!,
  database: postgresAdapter(new Pool({ connectionString: process.env.DATABASE_URL })),
  email: { appName: "My App", adapter: nodemailerEmail(transport, { from: "My App <me@gmail.com>" }) },
});

export const authHandler = createHandler(auth, { baseURL: "https://myapp.com" });`}</Code>
            <Code title="3. app/api/auth/[...rusauth]/route.ts">{`
import { toNextHandler } from "@rusauth/next";
import { authHandler } from "@/lib/auth";

export const { GET, POST, OPTIONS } = toNextHandler(authHandler);`}</Code>
            <Code title="Then, in any component">{`
import { createAuthClient } from "@rusauth/client";
const client = createAuthClient();

const result = await client.signIn({ email, password });
if (!result.ok) showError(result.error.code); // INVALID_CREDENTIALS, RATE_LIMITED, ...`}</Code>
          </div>

          <Link href="/docs" className="w-fit text-sm font-semibold text-[#BA5B55] transition-colors hover:text-[#EAEAEA]">
            Full guide in the documentation &rarr;
          </Link>
        </Section>

        <Section id="packages" eyebrow="Packages" title="Use only what you need">
          <div className="grid gap-4 sm:grid-cols-2">
            {PACKAGES.map((pkg) => (
              <div key={pkg.name} className={`${card} flex items-start gap-4 p-5`}>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center border border-[#BA5B55]/40 bg-[#BA5B55]/10 text-[#BA5B55]">
                  <PackageIcon size={20} />
                </span>
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">{pkg.name}</p>
                  <p className="mt-1.5 text-sm leading-6 text-[#787878]">{pkg.text}</p>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section
          id="security"
          eyebrow="Security"
          title="Secure by default"
          intro="The defaults follow current guidance (OWASP, NIST), and every rule below is covered by automated tests, including tests against a real Postgres database."
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <FeatureCard icon={ShieldIcon} title="Nothing to steal" text="Passwords are Argon2id hashes and session tokens are stored only as SHA-256 hashes." />
            <FeatureCard icon={Lock} title="No guessing" text="Codes allow 5 tries, expire in 10 minutes and are rate limited per email, IP and user." />
            <FeatureCard icon={CodeIcon} title="No probing" text="Login and password reset answer the same way whether or not an account exists." />
          </div>
          <Link href="/docs#security" className="w-fit text-sm font-semibold text-[#BA5B55] transition-colors hover:text-[#EAEAEA]">
            Every protection, explained &rarr;
          </Link>
        </Section>

        <Section id="developer" eyebrow="Developer" title="Built by">
          <DeveloperCard />
        </Section>
      </main>

      <SiteFooter />
    </div>
  );
}
