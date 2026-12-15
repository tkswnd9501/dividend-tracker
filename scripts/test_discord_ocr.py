import unittest
from discord_ocr import parse
class ParseTests(unittest.TestCase):
    def test_toss(self):
        self.assertEqual(parse("SCHD\n$1.25\n거래 유형 외화배당금입금\n입금일시 2025년 1월 10일 07:46\n총 금액(세전) $1.50\n외국납부세금 $0.25\n수수료 $0"),{"date":"2025-01-10","symbol":"SCHD","amount":1.25,"currency":"USD","gross":1.50,"tax":0.25,"fee":0.0})
    def test_mismatch(self):
        self.assertIsNone(parse("SCHD\n$1.26\n거래 유형 외화배당금입금\n입금일시 2025년 1월 10일\n총 금액(세전) $1.50\n외국납부세금 $0.25\n수수료 $0"))
    def test_missing(self):
        self.assertIsNone(parse("SCHD\n$1.25\n외화배당금입금"))
if __name__=="__main__":unittest.main()
