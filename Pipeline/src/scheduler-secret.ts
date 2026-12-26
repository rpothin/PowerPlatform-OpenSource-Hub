export function constantTimeSecretEqual(received: string, expected: string): boolean {
  let difference = received.length ^ expected.length;
  for (let index = 0; index < expected.length; index += 1) {
    const receivedCode = index < received.length ? received.charCodeAt(index) : 0;
    difference |= receivedCode ^ expected.charCodeAt(index);
  }
  return difference === 0;
}
