import type { User } from '../domain/users.js';

export interface NewUser {
  readonly id: string;
  readonly clerkUserId: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly timezone: string;
  readonly createdAt: Date;
}

export interface UserRepository {
  get(id: string): Promise<User | null>;
  getByClerkUserId(clerkUserId: string): Promise<User | null>;
  /**
   * Stores a new user unless one with the same Clerk id exists, and returns the stored user
   * either way, so two first requests from one person create one user.
   */
  provision(user: NewUser): Promise<User>;
}
