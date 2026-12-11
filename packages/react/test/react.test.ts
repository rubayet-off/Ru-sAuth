import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToString } from "react-dom/server";

import type { AuthClient, ClientUser } from "@rusauth/client";

import { AuthProvider, usePermission, useRole, useSession, useUser } from "../src/index.ts";

const user = {
  id: "u1",
  email: "a@example.com",
  name: "A",
  roles: ["seller"],
  permissions: ["product:*"],
} as unknown as ClientUser;

const fakeClient = { getSession: async () => ({ ok: false }), subscribe: () => () => {} } as unknown as AuthClient;

function Probe() {
  const session = useSession();
  const current = useUser();
  return createElement(
    "p",
    null,
    `${session.status}|${current?.email ?? "-"}|${usePermission("product:create")}|${usePermission("users:read")}|${useRole("seller")}`,
  );
}

describe("@rusauth/react", () => {
  test("the server-known user renders without a loading state", () => {
    const html = renderToString(createElement(AuthProvider, { client: fakeClient, initialUser: user }, createElement(Probe)));
    assert.match(html, /authenticated\|a@example\.com\|true\|false\|true/);
  });

  test("signed out and unknown states", () => {
    assert.match(
      renderToString(createElement(AuthProvider, { client: fakeClient, initialUser: null }, createElement(Probe))),
      /unauthenticated\|-\|false\|false\|false/,
    );
    assert.match(renderToString(createElement(AuthProvider, { client: fakeClient }, createElement(Probe))), /loading\|-/);
  });

  test("hooks outside the provider explain the mistake", () => {
    assert.throws(() => renderToString(createElement(Probe)), /must be used inside <AuthProvider>/);
  });
});
