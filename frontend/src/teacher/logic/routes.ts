// Classroom voice modes → which audio groups each machine listens to / talks on. Pure.

export const G = { CLASS: 0, TEACHER_ONLY: 1, PRIVATE: 2, FIRST_GROUP: 10 };

export type Voice =
  | { kind: "none" }
  | { kind: "broadcast" }
  | { kind: "demo"; ids: string[] }
  | { kind: "intercom"; id: string; listenIn: boolean }
  | { kind: "groups"; groups: string[][]; listen: number | null; join: number | null }
  | { kind: "monitor"; id: string }
  | { kind: "interpret"; translator: string; teacherSource: boolean; comment: boolean }
  | { kind: "roleplay"; actors: string[] };

export type Route = { listen: number[]; talk: number[] };

/** Per-machine routes for a voice mode; `students` has exactly one entry per id in `ids`. */
export function routesFor(v: Voice, ids: string[]): { teacher: Route; students: Record<string, Route> } {
  const none = (): Route => ({ listen: [], talk: [] });
  const students: Record<string, Route> = Object.fromEntries(ids.map((id) => [id, none()]));
  let teacher = none();
  const all = (r: Route) => ids.forEach((id) => (students[id] = { listen: [...r.listen], talk: [...r.talk] }));
  // students named by the mode but not in `ids` get no route
  const one = (id: string, r: Route) => {
    if (Object.hasOwn(students, id)) students[id] = r;
  };
  switch (v.kind) {
    case "broadcast":
      teacher = { listen: [], talk: [G.CLASS] };
      all({ listen: [G.CLASS], talk: [] });
      break;
    case "demo":
      teacher = { listen: [G.CLASS], talk: [] };
      all({ listen: [G.CLASS], talk: [] });
      v.ids.forEach((id) => one(id, { listen: [G.CLASS], talk: [G.CLASS] }));
      break;
    case "intercom":
      teacher = { listen: [G.PRIVATE], talk: [G.PRIVATE] };
      if (v.listenIn) all({ listen: [G.PRIVATE], talk: [] });
      one(v.id, { listen: [G.PRIVATE], talk: [G.PRIVATE] });
      break;
    case "groups":
      v.groups.forEach((g, i) => g.forEach((id) => one(id, { listen: [G.FIRST_GROUP + i], talk: [G.FIRST_GROUP + i] })));
      if (v.join != null) teacher = { listen: [G.FIRST_GROUP + v.join], talk: [G.FIRST_GROUP + v.join] };
      else if (v.listen != null) teacher = { listen: [G.FIRST_GROUP + v.listen], talk: [] };
      break;
    case "monitor":
      teacher = { listen: [G.PRIVATE], talk: [] };
      one(v.id, { listen: [], talk: [G.PRIVATE] });
      break;
    case "interpret":
      if (v.comment) {
        // "Teacher comments": the clip pauses and the whole class hears the teacher
        teacher = { listen: [], talk: [G.CLASS] };
        all({ listen: [G.CLASS], talk: [] });
      } else {
        // teacher (source) → CLASS → translator → TEACHER_ONLY → everyone else and the teacher
        teacher = { listen: [G.TEACHER_ONLY], talk: v.teacherSource ? [G.CLASS] : [] };
        all({ listen: [G.TEACHER_ONLY], talk: [] });
        one(v.translator, { listen: [G.CLASS], talk: [G.TEACHER_ONLY] });
      }
      break;
    case "roleplay":
      teacher = { listen: [G.CLASS], talk: [] };
      all({ listen: [G.CLASS], talk: [] });
      v.actors.forEach((id) => one(id, { listen: [G.CLASS], talk: [G.CLASS] }));
      break;
  }
  return { teacher, students };
}
