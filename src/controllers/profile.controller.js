const PROFILE_FIELDS = ["id", "email", "name", "timezone", "locale", "role", "createdAt"];

function publicProfile(user) {
  const out = {};
  for (const field of PROFILE_FIELDS) out[field] = user[field];
  return out;
}

export class ProfileController {
  constructor(profileService) {
    this.profileService = profileService;
    this.getMe = this.getMe.bind(this);
    this.updateMe = this.updateMe.bind(this);
  }

  async getMe(req, res, next) {
    try {
      const user = await this.profileService.getProfile(req.user.id);
      res.json({ user: publicProfile(user) });
    } catch (err) {
      next(err);
    }
  }

  async updateMe(req, res, next) {
    try {
      const user = await this.profileService.updateProfile(req.user.id, req.body || {});
      res.json({ user: publicProfile(user) });
    } catch (err) {
      next(err);
    }
  }
}
