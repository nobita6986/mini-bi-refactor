import "server-only";

export async function checkBranchNavAccess(input: {
  authSubject: string;
  appUserId: string;
}): Promise<boolean> {
  void input;
  return false;
}
