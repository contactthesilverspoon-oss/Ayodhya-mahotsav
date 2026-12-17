import mongoose from 'mongoose';
import { Admin } from '../models/Admin.js';
import { Mediator } from '../models/Mediator.js';

export interface StaffActorSummary {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'mediator';
}

export async function resolveStaffActorsByIds(
  rawIds: string[]
): Promise<Map<string, StaffActorSummary>> {
  const uniqueIds = Array.from(
    new Set(rawIds.filter((id) => mongoose.isValidObjectId(id)))
  ).map((id) => new mongoose.Types.ObjectId(id));

  const map = new Map<string, StaffActorSummary>();
  if (uniqueIds.length === 0) {
    return map;
  }

  const inFilter = mongoose.trusted({ $in: uniqueIds });
  const [admins, mediators] = await Promise.all([
    Admin.find({ _id: inFilter }).select('name email').lean(),
    Mediator.find({ _id: inFilter }).select('name email').lean(),
  ]);

  for (const a of admins) {
    const id = a._id.toString();
    map.set(id, { id, name: a.name, email: a.email, role: 'admin' });
  }
  for (const m of mediators) {
    const id = m._id.toString();
    map.set(id, { id, name: m.name, email: m.email, role: 'mediator' });
  }

  return map;
}
