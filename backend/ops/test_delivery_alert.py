import sqlite3
import unittest
from delivery_alert import init,process

class DeliveryTest(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        init(self.db)
        self.messages=[]
        self.at=1798716600
        self.event=dict(type="progress_log_operation",operation="delivery_readiness",stage="final",status="blocked",
                        className="IC2419",classId="1417",sessionId="38949",sessionNumber=6,
                        startsAt="2026-12-31 19:00:00",serverOccurredAt="2026-12-31T11:30:00.000Z",
                        code="EMPTY_ROSTER",student="do not send",raw="secret")

    def post(self,**fields):
        process(self.db,dict(self.event,**fields),self.at,lambda text:self.messages.append(text) or 1)

    def test_replay(self):
        self.post(status="ready")
        self.post()
        init(self.db)
        self.post()
        self.post(sessionId="38950",status="ready")
        self.post(status="recovered")
        self.post(status="assigned")
        self.assertEqual(self.messages,["IC2419 · Buổi 6 · Danh sách trống","IC2419 · Buổi 6 · Đã phục hồi"])

    def test_unknown(self):
        with self.assertRaises(TimeoutError):
            process(self.db,self.event,self.at,lambda msg: (_ for _ in ()).throw(TimeoutError()))
        self.post()
        self.post(status="ready")
        self.assertFalse(self.messages)

    def test_boundaries(self):
        self.post(className="Bad\nname")
        self.post(stage="recover")
        self.post(serverOccurredAt="2026-12-31T11:29:59.999Z")
        self.post(sessionNumber=None)
        self.post(sessionNumber=True)
        self.post(sessionId=None)
        self.post(classId="0")
        self.post(operation="other")
        self.assertFalse(self.messages)
        self.post(code="Do not send this")
        self.assertEqual(self.messages,["IC2419 · Buổi 6 · Chưa xác minh được danh sách"])

if __name__ == "__main__":
    unittest.main()

