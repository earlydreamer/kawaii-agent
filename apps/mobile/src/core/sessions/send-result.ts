export type SendResult = 'sent' | 'not-sent';

/** 다른 이벤트가 바꾼 스냅샷 대신 이번 전송의 결과를 사용한다. */
export class SendFailure extends Error {
  constructor(readonly kind: 'rejected' | 'uncertain', message: string) { super(message); }
}
