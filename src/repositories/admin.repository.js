export class AdminRepository {
  constructor(db) {
    this.db = db;
  }

  // The database function validates the admin session token hash and role on
  // every call; no admin context is trusted from the client.
  async getOverview(tokenHash, now = new Date()) {
    const rows = await this.db.$queryRaw`
      SELECT admin_overview(${tokenHash}, ${now}) AS overview
    `;
    return rows[0]?.overview ?? null;
  }
}
