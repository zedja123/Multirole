// MASQPro: only in cores that support Domain with 3-4 players, null otherwise.
OCGFUNC(int, OCG_CreateMultiplayerDuel, (OCG_Duel* duel, const OCG_DuelOptions* options, const OCG_MultiplayerOptions* extra))
OCGFUNC(int, OCG_DuelRemovePlayer, (OCG_Duel duel, uint8_t team, uint8_t reason))
