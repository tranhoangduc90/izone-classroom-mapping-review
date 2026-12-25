export function missingRooms(catalog,linked){
 const active=catalog.classes.filter(r=>r.active);
 if(!active.length||new Set(active.map(r=>r.classCode)).size!==active.length)
   throw Error('AMBIGUOUS_CLASSES');
 return active.filter(r=>!linked.includes(r.classId));
}
export function practicePeople(snapshot){
 return snapshot.memberships.filter(m=>m.registrationStatus.toLowerCase()==='on_going')
  .map(m=>({contact:m.contactId,label:m.studentName}));
}
