import { expect, it } from 'vitest';
import { droppedAttachments, fileDrag } from '../src/components/composer-drop';

function transfer(files: File[], items: File[], types: string[] = ['Files']) {
  return {
    types, files, items: items.map(file => ({ kind: 'file', getAsFile: () => file })),
    getData: () => '',
  } as unknown as DataTransfer;
}

it('accepts a protected drag in Edge and takes each dropped file only once, in order', () => {
  const files = [new File(['a'], 'a.png'), new File(['b'], 'b.jpg')];
  expect(fileDrag(transfer([], []))).toBe(true);
  for (const data of [transfer(files, files), transfer([], files, [])]) {
    const result = droppedAttachments(data);
    expect(result).toHaveLength(2);
    expect(result?.[0]).toBe(files[0]);
    expect(result?.[1]).toBe(files[1]);
  }
});

it('preserves plain text and links and distinguishes unreadable files', () => {
  const text = transfer([], [], ['text/plain', 'text/uri-list']);
  expect(fileDrag(text)).toBe(false);
  expect(droppedAttachments(text)).toBeUndefined();
  expect(droppedAttachments(transfer([], []))).toEqual([]);
});
