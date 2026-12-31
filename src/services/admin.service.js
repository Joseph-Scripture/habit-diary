export class AdminService {
  constructor(adminRepo) {
    this.adminRepo = adminRepo;
  }

  async getOverview({ sessionTokenHash, now = new Date() }) {
    return this.adminRepo.getOverview(sessionTokenHash, now);
  }
}
