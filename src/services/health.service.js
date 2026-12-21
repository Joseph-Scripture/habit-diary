export class HealthService {
  constructor(healthRepo) {
    this.healthRepo = healthRepo;
  }

  async check() {
    await this.healthRepo.ping();
    return { status: "ok", database: "up" };
  }
}
