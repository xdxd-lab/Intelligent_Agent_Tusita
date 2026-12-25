declare namespace Cloudflare {
  interface Env {
    DB: D1Database
    TUSITA_ADMIN_LOGIN?: string
    TUSITA_SETUP_CODE?: string
    TUSITA_CALLBACKS?: string
    TUSITA_CALLBACK_HOSTS?: string
    /** Only configure behind an authenticated proxy which replaces incoming identity headers. */
    BOTSPACE_OWNER_ID?: string
  }
}
