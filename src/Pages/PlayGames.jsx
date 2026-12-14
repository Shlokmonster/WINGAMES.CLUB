import React, { useState, useEffect, useRef } from 'react';
import { FaDice, FaSpinner, FaInfoCircle, FaCoins, FaTrophy, FaMoneyBillWave, FaGamepad, FaChevronLeft, FaChevronRight, FaUser, FaQuestionCircle, FaDollarSign, FaInfo } from 'react-icons/fa';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { supabase } from '../lib/supabase';
import { ToastContainer, toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { BsInfoCircleFill } from 'react-icons/bs';

const MATCHMAKING_TIMEOUT = 120000; // 120 seconds

const PlayGames = () => {
    // User and wallet state
    const [user, setUser] = useState(null);
    const [username, setUsername] = useState('');
    const [walletBalance, setWalletBalance] = useState(0);
    
    // Game room state
    const [gameRoom, setGameRoom] = useState(() => {
    const stored = localStorage.getItem('matchedGameRoom');
    return stored ? JSON.parse(stored) : null;
});
    const [isReady, setIsReady] = useState(false);
    const [opponentReady, setOpponentReady] = useState(false);
    const [roomCode, setRoomCode] = useState('');
    const [isCreator, setIsCreator] = useState(false);
    const [showRoomInput, setShowRoomInput] = useState(false);
    const [matchStatus, setMatchStatus] = useState('');
    const [isReconnecting, setIsReconnecting] = useState(false);
    const [opponentDisconnectedInfo, setOpponentDisconnectedInfo] = useState(null);
    const hasNavigatedRef = useRef(false);
    
    // Battle creation state
    const [battleAmount, setBattleAmount] = useState('');
    const [battleComment, setBattleComment] = useState('');
    const [openBattles, setOpenBattles] = useState([]);
    const [realBattles, setRealBattles] = useState([]);
    // No runningBattles state needed for rendering
    const openScrollRef = useRef(null);
    const runningScrollRef = useRef(null);

    const scrollList = (ref, direction) => {
        if (ref.current) {
            const scrollAmount = 300; // scroll step in pixels
            ref.current.scrollBy({
                left: direction === 'left' ? -scrollAmount : scrollAmount,
                behavior: 'smooth'
            });
        }
    };

    const handleMouseDown = (e, ref) => {
        if (!ref.current) return;
        ref.current.isDown = true;
        ref.current.startX = e.pageX - ref.current.offsetLeft;
        ref.current.scrollLeftStart = ref.current.scrollLeft;
    };

    const handleMouseLeave = (ref) => {
        if (!ref.current) return;
        ref.current.isDown = false;
    };

    const handleMouseUp = (ref) => {
        if (!ref.current) return;
        ref.current.isDown = false;
    };

    const handleMouseMove = (e, ref) => {
        if (!ref.current || !ref.current.isDown) return;
        e.preventDefault();
        const x = e.pageX - ref.current.offsetLeft;
        const walk = (x - ref.current.startX) * 1.5;
        ref.current.scrollLeft = ref.current.scrollLeftStart - walk;
    };

    // Listen for real running battles
    // Handler for running battles update
    function handleRunningBattlesUpdate(data) {
        const now = Date.now();
        const battlesWithTimestamp = (data.runningBattles || []).map(battle => ({
            ...battle,
            receivedAt: now
        }));
        setRealBattles(battlesWithTimestamp);
    }
    // Top-level robust handler for match cancelled
    const handleMatchCancelled = (data) => {
        // Only notify the user, do not clear state or close modal
        toast.info(data?.message || 'The match has been cancelled by your opponent.');
    };


    // Timer state for auto-cancel
    const [roomCodeTimer, setRoomCodeTimer] = useState(180);
    const timerRef = useRef(null);

    // Refs to avoid stale closures in socket listeners
    const gameRoomRef = useRef(gameRoom);
    gameRoomRef.current = gameRoom;
    const userRef = useRef(user);
    userRef.current = user;
    const usernameRef = useRef(username);
    usernameRef.current = username;



    // Start/cancel timer when modal opens/closes or code is shared
    useEffect(() => {
        // Only run timer if modal is open, gameRoom exists, and code is NOT shared
        if (showRoomInput && gameRoom && !gameRoom.codeShared) {
            setRoomCodeTimer(180);
            if (timerRef.current) clearInterval(timerRef.current);
            timerRef.current = setInterval(() => {
                setRoomCodeTimer(prev => {
                    if (prev <= 1) {
                        clearInterval(timerRef.current);
                        // Auto-cancel match if code still not shared
                        handleCancelMatch({ message: 'Room code was not shared in time. Match cancelled automatically.' });
                        return 0;
                    }
                    return prev - 1;
                });
            }, 1000);
        } else {
            // Clear timer if modal closes or code is shared
            if (timerRef.current) {
                clearInterval(timerRef.current);
                timerRef.current = null;
            }
            setRoomCodeTimer(180);
        }
        return () => {
            if (timerRef.current) {
                clearInterval(timerRef.current);
                timerRef.current = null;
            }
        };
    }, [showRoomInput, gameRoom?.codeShared]);

    // Remove real battles after 10 minutes
    useEffect(() => {
        const interval = setInterval(() => {
            const now = Date.now();
            setRealBattles(prev => prev.filter(battle => (now - battle.receivedAt) < 10 * 60 * 1000));
        }, 60 * 1000);
        return () => clearInterval(interval);
    }, []);
    // For rendering, always combine fake and real battles in the JSX directly
    const [isCreatingBattle, setIsCreatingBattle] = useState(false);
    const [isJoiningBattle, setIsJoiningBattle] = useState(false);
    const [joiningBattleId, setJoiningBattleId] = useState(null);
    
    // Utility state
    const [error, setError] = useState('');
    const socketRef = useRef(null);
    const navigate = useNavigate();

    useEffect(() => {
        let isMounted = true;
        let authSubscription = null;
        let refreshAttempted = false;
        let latestAccessToken = null;
        let signedOut = false;

        // Get current user, session token, and initialize authenticated Socket.IO connection
        const initAuthAndSocket = async () => {
            const { data: { session }, error: sessionError } = await supabase.auth.getSession();
            if (sessionError) {
                console.error('Error fetching Supabase session:', sessionError);
            }

            const { data: { user } } = await supabase.auth.getUser();
            if (!isMounted) return;

            if (user) {
                setUser(user);
                console.log('Current user set:', user.id);
                
                // Get username from profiles with self-healing fallback
                let { data, error } = await supabase
                    .from('profiles')
                    .select('username')
                    .eq('id', user.id)
                    .maybeSingle();
                
                if (error) {
                    console.error('Error fetching profile:', error);
                } else if (!data) {
                    // Profile is missing, self-heal it
                    const randomUsername = 'user' + Math.floor(100000 + Math.random() * 900000);
                    const { data: newProfile, error: createError } = await supabase
                        .from('profiles')
                        .insert([{ id: user.id, username: randomUsername }])
                        .select('username')
                        .single();
                    
                    if (!createError && newProfile) {
                        setUsername(newProfile.username);
                        console.log('Username created and set:', newProfile.username);
                    }
                } else {
                    setUsername(data.username);
                    console.log('Username set:', data.username);
                }
            }

            const initialToken = latestAccessToken || session?.access_token;
            if (!isMounted || signedOut || !initialToken) {
                console.warn('No active Supabase access token; skipping Socket.IO connection.');
                return;
            }

            // Initialize Socket.IO connection with Supabase access token
            console.log('Connecting to socket server:', import.meta.env.VITE_BACKEND_URL);
            socketRef.current = io(import.meta.env.VITE_BACKEND_URL, {
                auth: {
                    token: initialToken
                }
            });

            // Connection status listeners
            socketRef.current.on('connect', () => {
                refreshAttempted = false;
                console.log('Socket connected successfully! ID:', socketRef.current.id);
                toast.success('Connected to matchmaking server!');

                // If user has an active roomCode, automatically request authoritative snapshot
                if (gameRoomRef.current?.roomCode) {
                    setIsReconnecting(true);
                    socketRef.current.emit('rejoinRoom', {
                        roomCode: gameRoomRef.current.roomCode
                    });
                }
            });

            socketRef.current.on('disconnect', () => {
                if (gameRoomRef.current?.roomCode) {
                    setIsReconnecting(true);
                }
            });

            socketRef.current.on('connect_error', async (err) => {
                console.error('Socket connection error:', err);
                const isAuthError = err?.message?.toLowerCase().includes('authentication');

                if (isAuthError && !refreshAttempted) {
                    refreshAttempted = true;
                    const { data: refreshData, error: refreshError } = await supabase.auth.refreshSession();
                    const freshToken = refreshData?.session?.access_token;

                    if (!refreshError && freshToken && socketRef.current) {
                        socketRef.current.auth = { token: freshToken };
                        socketRef.current.connect();
                        return;
                    }

                    // Do not silently reconnect with a stale or expired token
                    if (socketRef.current) {
                        socketRef.current.disconnect();
                    }
                    toast.error('Session expired. Please sign in again.');
                    return;
                }

                if (isAuthError && socketRef.current) {
                    socketRef.current.disconnect();
                }
                toast.error(`Connection error: ${err.message}`);
            });

        socketRef.current.on('matchCancelled', handleMatchCancelled);
        socketRef.current.on('runningBattlesUpdate', handleRunningBattlesUpdate);

        // Original matchmaking event listeners
        socketRef.current.on('waitingForMatch', (data) => {
            setMatchStatus(data.message);
            toast.info(data.message);
        });
        
        socketRef.current.on('matchFound', (data) => {
            setIsMatchmaking(false);
            setIsCreator(data.isCreator);
            
            if (data.isCreator) {
                setMatchStatus(`Match found! You will create the room code.`);
                toast.success('Match found! You will create the room code.');
                setShowRoomInput(true);
            } else {
                setMatchStatus(`Match found! Waiting for opponent to create room code...`);
                toast.info('Match found! Waiting for opponent to create room code...');
            }
            
            setGameRoom({
                opponent: data.opponent,
                betAmount: data.betAmount || selectedAmount
            });
        });
        
        socketRef.current.on('roomCreated', (data) => {
            setMatchStatus(data.message);
            toast.info(data.message);
            setGameRoom(prev => ({
                ...prev,
                roomCode: data.roomCode,
                betAmount: prev.betAmount
            }));
        });
        
        socketRef.current.on('opponentJoined', (data) => {
            setMatchStatus(`Opponent ${data.opponent.username} has joined the room!`);
            toast.success(`Opponent ${data.opponent.username} has joined the room!`);
            setGameRoom(prev => {
                const updated = {
                    ...prev,
                    roomCode: data.roomCode,
                    opponent: data.opponent,
                    players: [
                        { userId: userRef.current?.id, username: usernameRef.current },
                        { userId: data.opponent.userId, username: data.opponent.username }
                    ],
                    betAmount: prev?.betAmount
                };
                localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                return updated;
            });
        });
        
        // New battle system event listeners
        socketRef.current.on('openBattlesUpdate', (data) => {
            setOpenBattles(data.openBattles || []);
        });
        
        socketRef.current.on('runningBattlesUpdate', (data) => {
            const now = Date.now();
            const battlesWithTimestamp = (data.runningBattles || []).map(battle => ({
                ...battle,
                receivedAt: now
            }));
            setRealBattles(battlesWithTimestamp);
        });
        
        socketRef.current.on('battleCreated', (data) => {
            toast.success('Battle created successfully!');
            setIsCreatingBattle(false);
            setBattleAmount('');
            setBattleComment('');
        });
        
        socketRef.current.on('battleMatched', (data) => {
            toast.success('Joined battle successfully!');
            setIsJoiningBattle(false);
            setJoiningBattleId(null);
            
            // Set game room with battle data to start room code exchange process
            const battle = data.battle;
            
            // Debug battle data
            console.log('BATTLE MATCHED DATA:', battle);
            console.log('Current user ID:', userRef.current?.id);
            console.log('Opponent ID:', battle.opponent?.userId);
            console.log('Viewer Role:', battle.viewerRole);
            console.log('Is Room Code Creator?', battle.isRoomCodeCreator);
            
            // Use the viewerRole from the server to determine if player is creator
            const isPlayerCreator = battle.viewerRole === 'creator';
            // Use isRoomCodeCreator to determine who should create the room code
            const isRoomCodeCreator = battle.isRoomCodeCreator === true;
            
            console.log('Is player creator?', isPlayerCreator);
            console.log('Is room code creator?', isRoomCodeCreator);
            
            // The opponent is already correctly set by the server
            const opponent = battle.opponent;
            console.log('Opponent is:', opponent);
            
            // Verify opponent is not the same as current user
            if (opponent.userId === userRef.current?.id) {
                console.error('ERROR: Opponent is the same as current user!');
                toast.error('Error: Opponent data is incorrect');
                return;
            }
            
            console.log('Setting game room with opponent:', opponent);
            
            const gameRoomObj = {
                roomCode: '',
                betAmount: battle.entryFee,
                opponent: opponent,
                codeShared: false, // Track if code has been shared yet
                battleId: battle.id, // Store battle ID for reference
                isRoomCodeCreator: isRoomCodeCreator // Store who should create the room code
            };
            setGameRoom(gameRoomObj);
            localStorage.setItem('matchedGameRoom', JSON.stringify(gameRoomObj));
            
            setIsCreator(isPlayerCreator);
            setShowRoomInput(true);
            setMatchStatus('You have been matched!'); // Show status immediately
            
            if (isRoomCodeCreator) {
                toast.info('Create a room in Ludo King app and share the code');
            } else {
                toast.info('Wait for your opponent to create and share a room code');
            }
        });
        
        socketRef.current.on('battleDeleted', (data) => {
            toast.info('Battle deleted');
        });
        
        socketRef.current.on('battleError', (data) => {
            toast.error(data.message);
            setIsCreatingBattle(false);
            setIsJoiningBattle(false);
            setJoiningBattleId(null);
        });
        
        socketRef.current.on('gameCreated', (data) => {
            setRoomCode(data.roomCode);
            setGameRoom(prev => {
                const updated = {
                    ...prev,
                    roomCode: data.roomCode,
                    betAmount: data.betAmount,
                    opponent: data.opponent
                };
                localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                return updated;
            });
            toast.success('Game created! Get ready to play.');
        });
        
        socketRef.current.on('roomJoined', (data) => {
            setMatchStatus(`You have joined the room!`);
            toast.success('You have joined the room!');
            setGameRoom(prev => {
                const updated = {
                    ...prev,
                    roomCode: data.roomCode,
                    opponent: data.opponent,
                    players: [
                        { userId: user?.id, username: username },
                        { userId: data.opponent.userId, username: data.opponent.username }
                    ],
                    betAmount: prev.betAmount
                };
                localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                return updated;
            });
        });
        
        // Handle wallet error messages
        socketRef.current.on('walletError', (data) => {
            console.log('Received wallet error:', data);
            toast.error(data.message);
            // Reset ready status if there was a wallet error
            setIsReady(false);
        });
        
        // Handle the new direct ready status updates (using refs to avoid stale closures)
        socketRef.current.on('directReadyUpdate', (data) => {
            console.log('Received directReadyUpdate:', data);
            const activeRoom = gameRoomRef.current;
            const activeUser = userRef.current;

            // Only process if this update is for our current room
            if (activeRoom && data.roomCode === activeRoom.roomCode && activeUser) {
                console.log('Processing direct ready update for room:', data.roomCode);

                // Determine which player is the current user and which is the opponent
                let currentPlayerInfo, opponentInfo;

                if (data.currentPlayer.userId === activeUser.id) {
                    currentPlayerInfo = data.currentPlayer;
                    opponentInfo = data.opponent;
                    console.log('Current user is the player who just updated ready status');
                } else if (data.opponent.userId === activeUser.id) {
                    currentPlayerInfo = data.opponent;
                    opponentInfo = data.currentPlayer;
                    console.log('Current user is the opponent of the player who just updated ready status');
                } else {
                    console.log('Could not identify current user in the update data');
                    return; // Skip processing if we can't identify the current user
                }
                
                // Update the ready status for both players
                console.log('Setting isReady to:', currentPlayerInfo.isReady);
                setIsReady(currentPlayerInfo.isReady);
                
                console.log('Setting opponentReady to:', opponentInfo.isReady);
                setOpponentReady(opponentInfo.isReady);
                
                // Show toast notification if opponent is ready
                if (opponentInfo.isReady) {
                    toast.info(`${opponentInfo.username} is ready!`, {
                        position: 'top-center',
                        autoClose: 3000
                    });
                }
                
                // Update the game room with the latest info
                setGameRoom(prevGameRoom => {
                    const updated = {
                        ...prevGameRoom,
                        opponent: {
                            ...prevGameRoom.opponent,
                            userId: opponentInfo.userId,
                            username: opponentInfo.username,
                            isReady: opponentInfo.isReady
                        },
                        allPlayersReady: data.allPlayersReady,
                        lastReadyUpdate: new Date().getTime() // Add a timestamp to force re-render
                    };
                    localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                    return updated;
                });
                
                // If all players are ready, show a more prominent notification
                if (data.allPlayersReady) {
                    console.log('All players are ready!');
                    toast.success('Both players are ready! Preparing to start the game...', {
                        position: 'top-center',
                        autoClose: 3000
                    });
                }
            }
        });
        
        socketRef.current.on('playerReadyUpdate', (data) => {
            console.log('Received playerReadyUpdate:', data);
            console.log('Current user:', userRef.current?.id);
            console.log('Current gameRoom:', gameRoomRef.current);
            console.log('Ready status from server:', data.readyStatus);
            console.log('Detailed player info:', data.players);
            
            // Only process if this update is for our current room
            if (gameRoomRef.current && data.roomCode === gameRoomRef.current.roomCode) {
                console.log('This update is for our current room');
                
                // Update ready status based on the server response
                if (data.readyStatus && userRef.current) {
                    console.log('Processing ready status update with data:', data.readyStatus);
                    console.log('Current user ID:', userRef.current.id);
                    console.log('All user IDs in ready status:', Object.keys(data.readyStatus));
                    
                    // Check if current user is ready
                    const isPlayerReady = data.readyStatus[userRef.current.id] || false;
                    setIsReady(isPlayerReady);
                    console.log('Setting isReady to:', isPlayerReady);
                    
                    // Find opponent's ready status from the detailed player info
                    if (data.players && data.players.length === 2) {
                        const currentPlayerInfo = data.players.find(p => p.userId === userRef.current.id);
                        const opponentInfo = data.players.find(p => p.userId !== userRef.current.id);
                        
                        if (opponentInfo) {
                            console.log('Found opponent in detailed player info:', opponentInfo);
                            setOpponentReady(opponentInfo.isReady);
                            
                            // Update opponent info in game room
                            setGameRoom(prevGameRoom => {
                                const updated = {
                                    ...prevGameRoom,
                                    opponent: {
                                        ...prevGameRoom.opponent,
                                        userId: opponentInfo.userId,
                                        username: opponentInfo.username,
                                        isReady: opponentInfo.isReady
                                    },
                                    lastReadyUpdate: new Date().getTime() // Add a timestamp to force re-render
                                };
                                localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                                return updated;
                            });
                        }
                    } else {
                        // Fallback to the old method if detailed player info is not available
                        const opponentId = gameRoomRef.current?.opponent?.userId;
                        console.log('Looking for opponent with ID:', opponentId);
                        
                        if (opponentId && data.readyStatus.hasOwnProperty(opponentId)) {
                            const isOpponentReady = data.readyStatus[opponentId] || false;
                            console.log('Setting opponentReady to:', isOpponentReady, 'for opponent ID:', opponentId);
                            setOpponentReady(isOpponentReady);
                        } else {
                            console.log('Cannot find opponent ID in readyStatus, trying fallback method');
                            
                            // Fallback: find any other user ID that's not the current user
                            const otherUserId = Object.keys(data.readyStatus).find(id => id !== userRef.current.id);
                            if (otherUserId) {
                                const isOtherUserReady = data.readyStatus[otherUserId] || false;
                                console.log('Fallback: Setting opponentReady to:', isOtherUserReady, 'for other user ID:', otherUserId);
                                setOpponentReady(isOtherUserReady);
                            } else {
                                console.error('Could not find any opponent ID in ready status data');
                            }
                        }
                    }
                }
                
                // Check if both players are ready
                const allPlayersReady = data.readyPlayers === data.totalPlayers;
                if (allPlayersReady) {
                    console.log('ALL PLAYERS READY - INITIATING REDIRECT SEQUENCE');
                    setMatchStatus('Both players ready! Redirecting to match verification...');
                    toast.success('Both players ready! Please verify your match result.');
                    
                    // Store game info and redirect to match verification
                    // This ensures BOTH players get redirected, not just the one who receives gameStart
                    const gameInfo = {
                        roomCode: gameRoomRef.current.roomCode,
                        betAmount: gameRoomRef.current.betAmount,
                        opponent: gameRoomRef.current.opponent?.username,
                        timestamp: new Date().toISOString()
                    };
                    
                    console.log('Storing game info and redirecting:', gameInfo);
                    localStorage.setItem('lastGameInfo', JSON.stringify(gameInfo));
                    
                    // Navigate to match verification page after a short delay (guarded against duplicates)
                    setTimeout(() => {
                        if (hasNavigatedRef.current) return;
                        hasNavigatedRef.current = true;
                        console.log('Executing navigation to match verification...');
                        navigate('/match-verification');
                    }, 2000);
                } else {
                    setMatchStatus(`${data.readyPlayers} of ${data.totalPlayers} players ready`);
                    toast.info(`${data.readyPlayers} of ${data.totalPlayers} players ready`);
                }
            } else {
                console.log('Ignoring update for different room');
            }
        });
        

        
        socketRef.current.on('gameStart', (data) => {
            console.log('Game starting with data:', data);
            console.log('Current gameRoom state:', gameRoomRef.current);
            console.log('Current user:', userRef.current?.id, usernameRef.current);
            
            // Force both players to be ready in the UI
            setIsReady(true);
            setOpponentReady(true);
            
            setMatchStatus('Both players ready! Redirecting to match verification...');
            toast.success('Both players ready! Please verify your match result.');
            
            // Ensure bet amount is a number
            let betAmount = parseInt(data.betAmount);
            if (isNaN(betAmount) && gameRoomRef.current) {
                betAmount = parseInt(gameRoomRef.current.betAmount);
            }
            if (isNaN(betAmount)) {
                betAmount = 0;
            }
            
            console.log('Using bet amount for game info:', betAmount);
            
            // Get the latest game room data
            const gameInfo = {
                roomCode: data.roomCode || gameRoomRef.current?.roomCode,
                betAmount: betAmount,
                opponent: data.opponent?.username || gameRoomRef.current?.opponent?.username,
                timestamp: new Date().toISOString()
            };
            
            console.log('Storing game info:', gameInfo);
            localStorage.setItem('lastGameInfo', JSON.stringify(gameInfo));

            // Navigate to match verification page after a short delay (guarded against duplicates)
            console.log('Starting navigation timeout...');
            setTimeout(() => {
                if (hasNavigatedRef.current) return;
                hasNavigatedRef.current = true;
                console.log('Executing navigation to match verification...');
                navigate('/match-verification');
            }, 2000);
        });
        
        socketRef.current.on('playerLeft', (data) => {
            setMatchStatus(data.message);
            toast.error(data.message);
            setTimeout(() => {
                setGameRoom(null);
                setIsReady(false);
                setOpponentReady(false);
                setShowRoomInput(false);
                setRoomCode('');
            }, 3000);
        });
        
        socketRef.current.on('roomError', (data) => {
            setError(data.message);
            toast.error(data.message);
            setTimeout(() => setError(''), 5000);
        });
        
        socketRef.current.on('roomSnapshot', (snapshot) => {
            console.log('Received authoritative roomSnapshot:', snapshot);
            setIsReconnecting(false);

            const restoredRoom = {
                ...(gameRoomRef.current || {}),
                roomCode: snapshot.roomCode,
                battleId: snapshot.battleId || gameRoomRef.current?.battleId,
                betAmount: snapshot.betAmount,
                status: snapshot.status,
                version: snapshot.version,
                codeShared: Boolean(snapshot.roomCode),
                isRoomCodeCreator: Boolean(snapshot.you?.isCreator),
                opponent: snapshot.opponent ? {
                    userId: snapshot.opponent.userId,
                    username: snapshot.opponent.username,
                    isReady: Boolean(snapshot.opponent.ready)
                } : gameRoomRef.current?.opponent,
                players: snapshot.players
            };

            setGameRoom(restoredRoom);
            localStorage.setItem('matchedGameRoom', JSON.stringify(restoredRoom));
            setRoomCode(snapshot.roomCode);
            setIsCreator(Boolean(snapshot.you?.isCreator));
            setIsReady(Boolean(snapshot.you?.ready));
            setOpponentReady(Boolean(snapshot.opponent?.ready));
            setShowRoomInput(true);

            if (snapshot.opponent?.disconnected) {
                setOpponentDisconnectedInfo({
                    username: snapshot.opponent.username,
                    reconnectDeadline: snapshot.opponent.reconnectDeadline
                });
                setMatchStatus(`${snapshot.opponent.username || 'Opponent'} disconnected. Waiting up to 30s to reconnect...`);
            } else {
                setOpponentDisconnectedInfo(null);
                setMatchStatus('Reconnected to room.');
            }
            toast.success('Reconnected to room!');
        });

        socketRef.current.on('opponentDisconnected', (data) => {
            setOpponentDisconnectedInfo({
                username: data.username,
                reconnectDeadline: data.reconnectDeadline
            });
            setMatchStatus(data.message || `${data.username || 'Opponent'} disconnected. Waiting up to 30s...`);
            toast.warning(data.message || 'Opponent disconnected. Waiting 30s for reconnection...');
        });

        socketRef.current.on('opponentReconnected', (data) => {
            setOpponentDisconnectedInfo(null);
            setMatchStatus(data.message || 'Opponent reconnected!');
            toast.success(data.message || 'Opponent reconnected!');
        });

        socketRef.current.on('roomAbandoned', (data) => {
            setIsReconnecting(false);
            setOpponentDisconnectedInfo(null);
            setMatchStatus(data.message || 'Match abandoned after disconnect grace period expired.');
            toast.error(data.message || 'Match abandoned after 30s grace period expired.');
            localStorage.removeItem('matchedGameRoom');
            setGameRoom(null);
            setIsReady(false);
            setOpponentReady(false);
            setShowRoomInput(false);
            setRoomCode('');
        });

        socketRef.current.on('rejoinError', (data) => {
            setIsReconnecting(false);
            if (data.reason === 'ROOM_NOT_FOUND' || data.reason === 'ROOM_CLOSED' || data.reason === 'NOT_A_MEMBER') {
                localStorage.removeItem('matchedGameRoom');
                setGameRoom(null);
                setShowRoomInput(false);
            }
            toast.error(data.message || 'Could not rejoin room.');
        });

        // Listen for roomCodeAvailable (opponent receives room code in real-time)
        socketRef.current.on('roomCodeAvailable', (data) => {
            console.log('Received roomCodeAvailable:', data);
            setRoomCode(data.roomCode);
            setGameRoom(prev => {
                if (!prev) return null;
                const updated = {
                    ...prev,
                    roomCode: data.roomCode,
                    codeShared: true // Mark that code has been shared
                };
                localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
                return updated;
            });
            setShowRoomInput(true);
            setMatchStatus('Room code received. Join this room in Ludo King app, then click Ready.');
            toast.success('Room code received! Join this room in Ludo King app, then click I\'M READY.');
        });
        };

        initAuthAndSocket();

        const { data: authListener } = supabase.auth.onAuthStateChange((event, nextSession) => {
            if (event === 'SIGNED_OUT' || !nextSession?.access_token) {
                signedOut = true;
                latestAccessToken = null;
                if (socketRef.current) {
                    socketRef.current.disconnect();
                }
                return;
            }
            signedOut = false;
            latestAccessToken = nextSession.access_token;
            if (!socketRef.current) return;
            socketRef.current.auth = { token: nextSession.access_token };
            if (!socketRef.current.connected) {
                socketRef.current.connect();
            }
        });
        authSubscription = authListener?.subscription || null;
        
        // Cleanup on unmount
        return () => {
            isMounted = false;
            if (authSubscription) {
                authSubscription.unsubscribe();
            }
            if (socketRef.current) {
                console.log('Disconnecting socket...');
                socketRef.current.removeAllListeners();
                socketRef.current.disconnect();
                socketRef.current = null;
            }
        };
    }, [navigate]);

    // No longer needed since we're removing the matchmaking system

    useEffect(() => {
        // Fetch wallet balance
        const fetchWallet = async () => {
            if (!user) return;
            const { data, error } = await supabase
                .from('wallets')
                .select('balance')
                .eq('user_id', user.id)
                .single();
            if (data) setWalletBalance(data.balance);
        };
        fetchWallet();
        
        // Initial fetch of battles when user is loaded
        if (socketRef.current && user) {
            socketRef.current.emit('getOpenBattles');
            socketRef.current.emit('getRunningBattles');
        }
    }, [user]);

    // Battle system functions
    const handleCreateBattle = () => {
        if (!user) {
            toast.error('Please sign in to create a battle');
            return;
        }
        
        if (!battleAmount || isNaN(battleAmount) || parseInt(battleAmount) < 50) {
            toast.error('Minimum amount to create a room is ₹50');
            return;
        }
        
        const entryFee = parseInt(battleAmount);
        
        if (entryFee > walletBalance) {
            toast.error('Insufficient wallet balance');
            return;
        }
        
        setIsCreatingBattle(true);
        socketRef.current.emit('createBattle', {
            userId: user.id,
            username,
            entryFee,
            comment: battleComment
        });
    };
    
    const handleJoinBattle = (battleId) => {
        if (!user) {
            toast.error('Please sign in to join a battle');
            return;
        }
        
        setIsJoiningBattle(true);
        setJoiningBattleId(battleId);
        socketRef.current.emit('joinBattle', {
            battleId,
            userId: user.id,
            username
        });
    };
    
    const handleDeleteBattle = (battleId) => {
        if (!user) {
            toast.error('Please sign in to delete a battle');
            return;
        }
        
        socketRef.current.emit('deleteBattle', {
            battleId,
            userId: user.id
        });
    };

    const handleReady = () => {
        if (!gameRoom || !gameRoom.roomCode) return;
        
        console.log('Sending playerReady event with roomCode:', gameRoom.roomCode);
        setIsReady(true);
        socketRef.current.emit('playerReady', { 
            roomCode: gameRoom.roomCode,
            userId: user?.id,
            username: username
        });
    };

    // Cancel match handler
    const handleCancelMatch = () => {
        if (!gameRoom) return;
        // Emit cancelMatch event with battleId or roomCode, depending on what is available
        socketRef.current.emit('cancelMatch', {
            battleId: gameRoom.battleId,
            roomCode: gameRoom.roomCode,
            userId: user?.id,
            username: username
        });
        // Local UI update: close modal and reset state
        setShowRoomInput(false);
        setGameRoom(null);
        setRoomCode('');
        setMatchStatus('Match cancelled.');
        toast.info('Match cancelled.');
    };
    
    const createRoomCode = () => {
        if (!gameRoom || !user || !roomCode) return;
        const finalUsername = username || 'User';
        console.log('EMIT createRoomCode:', {
            userId: user.id,
            username: finalUsername,
            roomCode: roomCode.trim().toUpperCase(),
            opponentId: gameRoom.opponent.userId,
            opponentSocketId: gameRoom.opponent.socketId,
            betAmount: gameRoom.betAmount
        });
        socketRef.current.emit('createRoomCode', {
            userId: user.id,
            username: finalUsername,
            roomCode: roomCode.trim().toUpperCase(),
            opponentId: gameRoom.opponent.userId,
            opponentSocketId: gameRoom.opponent.socketId,
            betAmount: gameRoom.betAmount
        });
        
        // Update local game room state and persist to localStorage for reload recovery
        const normalizedCode = roomCode.trim().toUpperCase();
        setGameRoom(prev => {
            if (!prev) return null;
            const updated = {
                ...prev,
                roomCode: normalizedCode,
                codeShared: true
            };
            localStorage.setItem('matchedGameRoom', JSON.stringify(updated));
            return updated;
        });
    };
    
    const joinWithRoomCode = () => {
        if (!gameRoom || !user || !username || !roomCode) return;
        
        socketRef.current.emit('joinWithRoomCode', {
            userId: user.id,
            username,
            roomCode: roomCode.toUpperCase()
        });
    };

    return (
        <div className="play-games-container">
            <ToastContainer position="top-center" autoClose={4000} hideProgressBar={false} newestOnTop closeOnClick rtl={false} pauseOnFocusLoss draggable pauseOnHover />
            
            {/* Top Lobby Banner */}
            <div className="lobby-banner">
                <span className="banner-subtitle">ELITE PLAYER</span>
                <h1 className="banner-title">LOBBY</h1>
                <div className="banner-underline"></div>
            </div>

            {/* Create Battle Section */}
            <div className="create-battle-section">
                <h2 className="section-title">CREATE A BATTLE!</h2>
                <div className="battle-form">
                    <div className="battle-input-wrapper">
                        <span className="battle-input-icon circle-icon"><FaDollarSign /></span>
                        <input
                            type="number"
                            className="battle-input"
                            placeholder="Amount"
                            value={battleAmount}
                            onChange={(e) => setBattleAmount(e.target.value)}
                            disabled={isCreatingBattle}
                        />
                    </div>
                    <div className="battle-input-wrapper">
                        <span className="battle-input-icon circle-icon"><FaInfo /></span>
                        <input
                            type="text"
                            className="battle-input"
                            placeholder="Enter your comment"
                            value={battleComment}
                            onChange={(e) => setBattleComment(e.target.value)}
                            disabled={isCreatingBattle}
                        />
                    </div>
                    <button
                        className="set-battle-btn"
                        onClick={handleCreateBattle}
                        disabled={isCreatingBattle || !battleAmount || !user}
                    >
                        {isCreatingBattle ? <FaSpinner className="spinner-icon" /> : 'SET'}
                    </button>
                </div>
            </div>
            
            {/* Open Battles Section */}
            <div className="battles-section">
                <div className="section-header">
                    <h2 className="section-title"><FaDice className="header-title-icon" /> Open Battles</h2>
                </div>
                
                {/* List of Open Battles (Horizontal Scrollable or Centered Empty State) */}
                <div className="battles-scroll-wrapper">
                    {openBattles.length === 0 ? (
                        <div className="no-battles">
                            <FaInfoCircle />
                            <p>No open battles available</p>
                            <span>Create a battle to get started!</span>
                        </div>
                    ) : (
                        <>
                            <button className="scroll-arrow prev" onClick={() => scrollList(openScrollRef, 'left')}>
                                <FaChevronLeft />
                            </button>
                            <div 
                                className="battles-list scrollable" 
                                ref={openScrollRef}
                                onMouseDown={(e) => handleMouseDown(e, openScrollRef)}
                                onMouseLeave={() => handleMouseLeave(openScrollRef)}
                                onMouseUp={() => handleMouseUp(openScrollRef)}
                                onMouseMove={(e) => handleMouseMove(e, openScrollRef)}
                            >
                                {openBattles.map((battle) => (
                                    <div key={battle.id} className="battle-card">
                                        <div className="battle-header">
                                            <div className="player-column">
                                                <div className="avatar-circle"><FaUser /></div>
                                                <span className="player-name">{battle.creator?.username || 'Unknown'}</span>
                                            </div>
                                            <span className="vs-badge">vs</span>
                                            <div className="player-column">
                                                <span className="player-name">{battle.opponent?.username || 'Waiting...'}</span>
                                                <div className="avatar-circle">
                                                    {battle.opponent?.username ? <FaUser /> : <FaQuestionCircle />}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="battle-details">
                                            <div className="battle-fee">
                                                <span className="fee-label">Entry Fee</span>
                                                <span className="fee-amount">₹{battle.entryFee}</span>
                                            </div>
                                            <div className="battle-prize">
                                                <span className="prize-label">Prize</span>
                                                <span className="prize-amount">₹{battle.prize}</span>
                                            </div>
                                        </div>
                                        <div className="battle-actions">
                                            {battle.creator.userId === user?.id ? (
                                                <button
                                                    className="delete-battle-btn"
                                                    onClick={() => handleDeleteBattle(battle.id)}
                                                >
                                                    DELETE BATTLE
                                                </button>
                                            ) : (
                                                <button
                                                    className="join-battle-btn"
                                                    onClick={() => handleJoinBattle(battle.id)}
                                                    disabled={isJoiningBattle}
                                                >
                                                    {isJoiningBattle && joiningBattleId === battle.id ? (
                                                        <FaSpinner className="spinner" />
                                                    ) : (
                                                        'JOIN BATTLE'
                                                    )}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <button className="scroll-arrow next" onClick={() => scrollList(openScrollRef, 'right')}>
                                <FaChevronRight />
                            </button>
                        </>
                    )}
                </div>
            </div>
            
            {/* Running Battles Section */}
            <div className="battles-section running-battles">
                <h3 className="section-title"><FaGamepad className="header-title-icon" /> Running Battles</h3>
                
                {/* List of Running Battles (Horizontal Scrollable or Centered Empty State) */}
                <div className="battles-scroll-wrapper">
                    {realBattles.length === 0 ? (
                        <div className="no-battles">
                            <FaInfoCircle />
                            <p>No running battles</p>
                            <span>Join or create a battle to get started!</span>
                        </div>
                    ) : (
                        <>
                            <button className="scroll-arrow prev" onClick={() => scrollList(runningScrollRef, 'left')}>
                                <FaChevronLeft />
                            </button>
                            <div 
                                className="battles-list scrollable" 
                                ref={runningScrollRef}
                                onMouseDown={(e) => handleMouseDown(e, runningScrollRef)}
                                onMouseLeave={() => handleMouseLeave(runningScrollRef)}
                                onMouseUp={() => handleMouseUp(runningScrollRef)}
                                onMouseMove={(e) => handleMouseMove(e, runningScrollRef)}
                            >
                                {realBattles
                                    .filter(battle => 
                                        battle.creator?.username && 
                                        battle.opponent?.username && 
                                        battle.creator.username !== 'Unknown' &&
                                        battle.opponent.username !== 'Unknown' &&
                                        battle.entryFee && battle.entryFee > 0 &&
                                        battle.prize && battle.prize > 0
                                    )
                                    .map((battle) => (
                                    <div key={battle.id} className="battle-card running">
                                        <div className="battle-badge-container">
                                            <span className="status-badge active">In Progress</span>
                                        </div>
                                        <div className="battle-details running-grid">
                                            <div className="avatar-column">
                                                <div className="gaming-avatar-wrapper">
                                                    <FaUser className="gaming-avatar" />
                                                </div>
                                                <span className="avatar-username">{battle.creator?.username || 'Unknown'}</span>
                                            </div>
                                            <div className="running-match-info">
                                                <span className="match-id">MATCH ID: #{battle.id ? battle.id.substring(0, 4) : '0000'}</span>
                                                <span className="running-vs">VS</span>
                                            </div>
                                            <div className="avatar-column">
                                                <div className="gaming-avatar-wrapper">
                                                    <FaUser className="gaming-avatar" />
                                                </div>
                                                <span className="avatar-username">{battle.opponent?.username || 'Unknown'}</span>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <button className="scroll-arrow next" onClick={() => scrollList(runningScrollRef, 'right')}>
                                <FaChevronRight />
                            </button>
                        </>
                    )}
                </div>
            </div>
            
            {/* Room Code Input Modal */}
            {showRoomInput && gameRoom && (
                <div className="room-modal">
                    <div className="room-modal-content">
                        {console.log('RENDER - isCreator:', isCreator)}
                        {console.log('RENDER - gameRoom:', gameRoom)}
                        {console.log('RENDER - codeShared:', gameRoom.codeShared)}
                        <h3>{isCreator ? 'Create Room Code' : 'Enter Room Code'}</h3>
                        {isReconnecting && (
                            <p style={{ color: '#e67e22', fontWeight: 600 }}>Reconnecting to room...</p>
                        )}
                        {opponentDisconnectedInfo && (
                            <p style={{ color: '#e67e22', fontWeight: 600 }}>
                                {opponentDisconnectedInfo.username || 'Opponent'} disconnected. Waiting up to 30s to reconnect...
                            </p>
                        )}
                        <p>Opponent: {gameRoom.opponent?.username}</p>
                        <p>Bet Amount: ₹{gameRoom.betAmount}</p>
                        
                        {/* ROOM CODE CREATOR VIEW */}
                        {gameRoom.isRoomCodeCreator && (
                            <>
                                {/* Cancel button for creator before sharing code */}
                                {!gameRoom.codeShared && (
                                    <>
                                        <div className="mobile-modal-status">
    <span>{matchStatus}</span>
    <span style={{ display: 'block', fontWeight: 500, color: '#e67e22', marginTop: 4 }}>
        Time left: {roomCodeTimer}s
    </span>
</div>
                                        <button 
                                            className="cancel-match-btn"
                                            onClick={handleCancelMatch}
                                        >
                                            Cancel Match
                                        </button>
                                        <div className="creator-instructions">
                                            <p>1. Open Ludo King app</p>
                                            <p>2. Create a room</p>
                                            <p>3. Enter the room code below</p>
                                        </div>
                                        <input 
                                            type="text" 
                                            value={roomCode}
                                            onChange={(e) => setRoomCode(e.target.value)}
                                            placeholder="ENTER ROOM CODE"
                                            maxLength={8}
                                            className="room-code-input"
                                        />
                                        <div className="room-actions">
                                            <button 
                                                className="create-room-btn"
                                                onClick={createRoomCode}
                                                disabled={!roomCode || roomCode.trim().length < 4 || roomCode.trim().length > 12}
                                            >
                                                Share Code
                                            </button>
                                        </div>
                                    </>
                                )}
                                
                                {/* Room code creator after sharing code */}
                                {gameRoom.codeShared && (
                                    <>
                                        <p>You've shared the room code. Wait for opponent to join.</p>
                                        <div className="received-code">
                                            {roomCode}
                                        </div>
                                        <div className="room-actions">
    <button 
        className="ready-btn"
        onClick={handleReady}
    >
        I'M READY
    </button>
    <button
        className="cancel-btn"
        style={{marginLeft: '10px', background: '#e74c3c', color: '#fff'}} 
        onClick={handleCancelMatch}
    >
        Cancel Match
    </button>
</div>
                                    </>
                                )}
                            </>
                        )}
                        
                        {/* ROOM CODE RECEIVER VIEW */}
                        {!gameRoom.isRoomCodeCreator && (
                            <>
                                {/* Cancel button for receiver before code is shared */}
                                {!gameRoom.codeShared && (
                                    <>
                                        <div className="mobile-modal-status">
    <span>{matchStatus}</span>
    <span style={{ display: 'block', fontWeight: 500, color: '#e67e22', marginTop: 4 }}>
        Time left: {roomCodeTimer}s
    </span>
</div>
                                        <button 
                                            className="cancel-match-btn"
                                            onClick={handleCancelMatch}
                                        >
                                            Cancel Match
                                        </button>
                                        <p>Your opponent is creating a room in Ludo King. Waiting for room code...</p>
                                    </>
                                )}
                                
                                {/* Room code receiver after receiving code */}
                                {gameRoom.codeShared && (
                                    <>
                                        <p>Room code received. Join this room in Ludo King app.</p>
                                        <div className="received-code">
                                            {roomCode}
                                        </div>
                                        <div className="room-actions">
    <button 
        className="ready-btn"
        onClick={handleReady}
    >
        I'M READY
    </button>
    <button
        className="cancel-btn"
        style={{marginLeft: '10px', background: '#e74c3c', color: '#fff'}} 
        onClick={handleCancelMatch}
    >
        Cancel Match
    </button>
</div>
                                    </>
                                )}
                            </>
                        )}
                    </div>
                </div>
            )}
            
            {/* Ready Status Modal */}
            {gameRoom && gameRoom.roomCode && (isReady || opponentReady) && (
                <div className="ready-modal">
                    <div className="ready-modal-content">
                        <h3>Game Room: {gameRoom.roomCode}</h3>
                        <p>Opponent: {gameRoom.opponent?.username || 'Waiting...'}</p>
                        <p>{matchStatus}</p>
                        
                        <div className="ready-status">
                            <div className={`player-status ${isReady ? 'ready' : ''}`}>
                                You: {isReady ? 'Ready ✓' : 'Not Ready'}
                            </div>
                            <div className={`player-status ${opponentReady ? 'ready' : ''}`}>
                                Opponent: {opponentReady ? 'Ready ✓' : 'Not Ready'}
                            </div>
                        </div>
                        
                        {!isReady && (
                            <button 
                                className="ready-btn"
                                onClick={handleReady}
                            >
                                I'm Ready
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default PlayGames; 