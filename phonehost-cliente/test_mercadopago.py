import hashlib
import hmac
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import mercadopago_ph as mp
import servidor as app

class PaymentTests(unittest.TestCase):
    def test_notification(self):
        msg=b"id:123;request-id:event;ts:1234;"
        sig=hmac.new(b"test",msg,hashlib.sha256).hexdigest()
        env={"QUERY_STRING":"data.id=123","HTTP_X_REQUEST_ID":"event","HTTP_X_SIGNATURE":"ts=1234,v1="+sig}
        with patch.object(mp,"SECRET","test"):
            self.assertEqual(mp.signed_id(env),"123")
            self.assertIsNone(mp.signed_id({**env,"QUERY_STRING":"data.id=999"}))

    def test_approval(self):
        oid="0123456789abcdef"
        good=dict(id=123,external_reference="phonehost-"+oid,collector_id=9,status="approved",live_mode=True,
                  currency_id="BRL",transaction_amount=5)
        with tempfile.TemporaryDirectory() as tmp, patch.object(app,"DATA",Path(tmp)), patch.object(mp,"SELLER","9"), patch.object(mp,"TEST",False):
            app.setup()
            with closing(app.db()) as c:
                c.execute("INSERT INTO users(login) VALUES('pilot')")
                c.execute("INSERT INTO orders(id,uid) VALUES(?,1)",(oid,))
                c.execute("INSERT INTO mp_orders(id) VALUES(?)",(oid,))
                c.commit()
                for bad in [dict(status="pending"),dict(transaction_amount=1),dict(collector_id=10),dict(live_mode=False),dict(currency_id="USD"),dict(transaction_amount_refunded=5)]:
                    with patch.object(mp,"request",return_value={**good,**bad}),c:
                        mp.reconcile(c,"123",app.WEEK)
                    self.assertEqual(c.execute("SELECT expires FROM users").fetchone()[0],0)
                with patch.object(mp,"request",return_value=good),patch.object(mp.time,"time",return_value=100):
                    for _ in range(2):
                        with c: mp.reconcile(c,"123",app.WEEK)
                self.assertEqual(c.execute("SELECT expires FROM users").fetchone()[0],100+app.WEEK)
                self.assertEqual(c.execute("SELECT reference FROM orders").fetchone()[0],"mp:123")

if __name__=="__main__": unittest.main()

