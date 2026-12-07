// Fixture: a controller reading a repository directly must fail 'controllers-call-services'.
import { findAll } from '../repositories/repo.js';

export const route = findAll;
