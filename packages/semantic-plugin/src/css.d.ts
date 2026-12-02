// The workspace type-checks every package in one program, so this single
// ambient declaration covers the shared workbench stylesheet here and the
// shell stylesheet in the full-page package. Two wildcard declarations would
// collide on the exported member.
declare module '*.css' {
  const stylesheet: string;
  export default stylesheet;
}
