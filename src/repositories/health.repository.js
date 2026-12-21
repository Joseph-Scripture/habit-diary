export class HealthRepository {
  constructor(db) {
    this.db = db;
  }

  async ping() {
    await this.db.$queryRaw`SELECT 1`;
  }
}
