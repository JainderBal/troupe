// Fixture: the domain reaching into infra must fail the 'domain-is-pure' rule.
import { connect } from '../infra/db.js';

export const leaky = connect();
