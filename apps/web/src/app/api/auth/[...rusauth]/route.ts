import { toNextHandler } from "@rusauth/next";

import { authHandler } from "@/lib/server/auth";

// Every RusAuth route (/api/auth/sign-in, /api/auth/session, ...) in one line.
export const { GET, POST, OPTIONS } = toNextHandler(authHandler);
