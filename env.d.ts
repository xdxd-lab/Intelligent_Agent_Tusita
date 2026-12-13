declare namespace Cloudflare {
  interface Env {
    DB: D1Database
    /** Only configure behind an authenticated proxy which replaces incoming identity headers. */
    BOTSPACE_OWNER_ID?: string
  }
}
